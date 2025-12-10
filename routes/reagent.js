// routes/reagent.js
const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');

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
 * 支持 keyword 搜索，支持 mine / shared / all 三种视图
 */
router.get('/', authMiddleware, async (req, res) => {
  const { keyword = '', tab = 'all' } = req.query;
  const userId = req.user.id;

  try {
    let sql = `
      SELECT r.*, u.nickname as creator_name
      FROM reagents r
      LEFT JOIN users u ON r.created_by = u.id
      WHERE 1=1
    `;
    const params = [];

    if (tab === 'mine') {
      sql += ' AND r.created_by = ?';
      params.push(userId);
    } else if (tab === 'shared') {
      sql += ' AND r.is_shared = 1';
    } else {
      sql += ' AND (r.created_by = ? OR r.is_shared = 1)';
      params.push(userId);
    }

    if (keyword) {
      sql += ' AND r.name LIKE ?';
      params.push(`%${keyword}%`);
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
        isShared: r.is_shared === 1,
        groupId: r.group_id,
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
        isShared: r.is_shared === 1,
        groupId: r.group_id,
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
  const { name, description, unit, stockAmount, isShared, groupId } = req.body;
  if (!name) {
    return res.status(400).json({ code: 400, message: '试剂名称不能为空' });
  }

  try {
    const id = 'reag_' + Date.now();
    await pool.query(
      `INSERT INTO reagents (id, name, description, unit, stock_amount, is_shared, group_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        name,
        description || '',
        unit || '',
        stockAmount || 0,
        isShared ? 1 : 0,
        groupId || null,
        req.user.id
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
  const { name, description, unit, stockAmount, isShared, groupId } = req.body;
  try {
    await pool.query(
      `UPDATE reagents SET
        name = ?, description = ?, unit = ?, stock_amount = ?, is_shared = ?, group_id = ?
       WHERE id = ? AND created_by = ?`,
      [
        name,
        description || '',
        unit || '',
        stockAmount || 0,
        isShared ? 1 : 0,
        groupId || null,
        req.params.id,
        req.user.id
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
    await pool.query(
      'DELETE FROM reagents WHERE id = ? AND created_by = ?',
      [req.params.id, req.user.id]
    );
    res.json({ code: 0, message: '删除成功' });
  } catch (err) {
    console.error('删除试剂失败:', err);
    res.status(500).json({ code: 500, message: '删除试剂失败' });
  }
});

module.exports = router;