// routes/reagent.js
const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');
const xlsx = require('node-xlsx');

const router = express.Router();
// 格式化日期时间为 YYYY-MM-DD HH:mm（本地时间）
function formatDateTimeLocal(date) {
  if (!date) return '';
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}
/**
 * 获取试剂列表
 * 支持 keyword 搜索
 */
router.get('/', authMiddleware, async (req, res) => {
  const { keyword = '', outOfStock, libraryId } = req.query;
  const userId = req.user.id;

  if (!libraryId) {
    return res.status(400).json({ code: 400, message: '请选择试剂库' });
  }

  try {
    // 校验是否有权限访问该库
    const [membership] = await pool.query(
      'SELECT id FROM reagent_library_members WHERE library_id = ? AND user_id = ?',
      [libraryId, userId]
    );
    if (!membership.length) return res.status(403).json({ code: 403, message: '您未加入该试剂库，无权查看' });

    let sql = `
      SELECT r.*, u.nickname as creator_name
      FROM reagents r
      LEFT JOIN users u ON r.created_by = u.id
      WHERE r.library_id = ?
    `;
    const params = [libraryId];

    // 新逻辑：废除 tab 参数（不再区分 my/shared），任何人都能看到所有全局试剂
    if (keyword) {
      sql += ' AND r.name LIKE ?';
      params.push(`%${keyword}%`);
    }

    if (outOfStock === '1' || outOfStock === 'true') {
      sql += ' AND r.stock_amount <= 0';
    }

    sql += ' ORDER BY r.created_at DESC';

    const [rows] = await pool.query(sql, params);

    res.json({
      code: 0,
      data: rows.map(r => ({
        id: r.id,
        name: r.name,
        description: r.description,
        unit: r.unit,
        stockAmount: r.stock_amount,
        libraryId: r.library_id,
        createdBy: r.created_by,
        creatorName: r.creator_name,
        createdAt: formatDateTimeLocal(r.created_at)
      }))
    });
  } catch (err) {
    console.error('获取试剂列表失败:', err);
    res.status(500).json({ code: 500, message: '获取试剂列表失败' });
  }
});

/** 导出试剂列表为Excel */
router.get('/export', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const { libraryId } = req.query;
    
    if (!libraryId) {
      return res.status(400).json({ code: 400, message: '请选择试剂库' });
    }

    // 校验是否有权限访问该库
    const [membership] = await pool.query(
      'SELECT id FROM reagent_library_members WHERE library_id = ? AND user_id = ?',
      [libraryId, userId]
    );
    if (!membership.length) return res.status(403).json({ code: 403, message: '无权导出该试剂库' });

    let sql = `
      SELECT r.*, u.nickname as creator_name
      FROM reagents r
      LEFT JOIN users u ON r.created_by = u.id
      WHERE r.library_id = ?
    `;
    const params = [libraryId];

    // 去除了 tab 视图过滤，导出全局全部试剂
    
    sql += ' ORDER BY r.created_at DESC';

    const [rows] = await pool.query(sql, params);

    const excelData = [
      ['试剂名称', '描述', '单位', '库存量', '创建人', '创建时间']
    ];

    rows.forEach(r => {
      excelData.push([
        r.name,
        r.description || '-',
        r.unit || '-',
        r.stock_amount,
        r.creator_name || '-',
        formatDateTimeLocal(r.created_at)
      ]);
    });

    const buffer = xlsx.build([{ name: '试剂列表', data: excelData }]);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=' + encodeURIComponent('试剂列表.xlsx'));
    res.send(buffer);

  } catch (err) {
    console.error('导出Excel失败:', err);
    res.status(500).json({ code: 500, message: '导出Excel失败' });
  }
});

/** 获取试剂详情 */
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM reagents WHERE id = ?', [req.params.id]);
    if (!rows.length) {
      return res.status(404).json({ code: 404, message: '试剂不存在' });
    }
    const r = rows[0];
    res.json({
      code: 0,
      data: {
        id: r.id,
        name: r.name,
        description: r.description,
        unit: r.unit,
        stockAmount: r.stock_amount,
        libraryId: r.library_id,
        createdBy: r.created_by,
        createdAt: r.created_at
      }
    });
  } catch (err) {
    console.error('获取试剂详情失败:', err);
    res.status(500).json({ code: 500, message: '获取试剂详情失败' });
  }
});

/** 创建试剂 */
router.post('/', authMiddleware, async (req, res) => {
  const { name, description, unit, stockAmount, libraryId } = req.body;
  if (!name) return res.status(400).json({ code: 400, message: '试剂名称不能为空' });
  if (!libraryId) return res.status(400).json({ code: 400, message: '必须指定试剂库' });

  try {
    // 校验是否有权限
    const [membership] = await pool.query(
      'SELECT id FROM reagent_library_members WHERE library_id = ? AND user_id = ?',
      [libraryId, req.user.id]
    );
    if (!membership.length) return res.status(403).json({ code: 403, message: '无权操作' });

    const id = 'reag_' + Date.now();
    await pool.query(
      `INSERT INTO reagents (id, name, description, unit, stock_amount, created_by, library_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        name,
        description || '',
        unit || '',
        stockAmount || 0,
        req.user.id,
        libraryId
      ]
    );
    res.json({ code: 0, message: '创建成功', data: { id } });
  } catch (err) {
    console.error('创建试剂失败:', err);
    res.status(500).json({ code: 500, message: '创建试剂失败' });
  }
});

/** 更新试剂 */
router.put('/:id', authMiddleware, async (req, res) => {
  const { name, description, unit, stockAmount } = req.body;
  try {
    // 已经变为全局库，任何人随时都可以更新，所以去掉了 AND created_by = ? 这层锁限制
    await pool.query(
      `UPDATE reagents SET
        name = ?, description = ?, unit = ?, stock_amount = ?
       WHERE id = ?`,
      [
        name,
        description || '',
        unit || '',
        stockAmount || 0,
        req.params.id
      ]
    );
    res.json({ code: 0, message: '更新成功' });
  } catch (err) {
    console.error('更新试剂失败:', err);
    res.status(500).json({ code: 500, message: '更新试剂失败' });
  }
});

/** 删除试剂 */
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    // 全局试剂库，废除了仅限创建人删除的限制：任何人都可以删减试剂
    await pool.query(
      'DELETE FROM reagents WHERE id = ?',
      [req.params.id]
    );
    res.json({ code: 0, message: '删除成功' });
  } catch (err) {
    console.error('删除试剂失败:', err);
    res.status(500).json({ code: 500, message: '删除试剂失败' });
  }
});

module.exports = router;