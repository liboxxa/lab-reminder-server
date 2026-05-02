// routes/reagent.js
const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');
const xlsx = require('node-xlsx');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const router = express.Router();
const uploadDir = 'public/uploads/reagent_imports';
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname) || '.xlsx';
    cb(null, `reagent_import_${req.user.id}_${Date.now()}${ext}`);
  }
});
const upload = multer({ storage });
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

function parseNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    return Number.isNaN(num) ? null : num;
  }
  return null;
}

async function ensureLibraryAccess(libraryId, userId) {
  const [membership] = await pool.query(
    'SELECT id FROM reagent_library_members WHERE library_id = ? AND user_id = ?',
    [libraryId, userId]
  );
  return membership.length > 0;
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

/** 创建试剂 */
router.post('/', authMiddleware, async (req, res) => {
  const { name, description, unit, stockAmount, libraryId } = req.body;
  if (!name) return res.status(400).json({ code: 400, message: '试剂名称不能为空' });
  if (!libraryId) return res.status(400).json({ code: 400, message: '必须指定试剂库' });
  if (!unit) return res.status(400).json({ code: 400, message: '单位不能为空' });
  if (stockAmount === null || stockAmount === undefined || stockAmount === '') {
    return res.status(400).json({ code: 400, message: '库存不能为空' });
  }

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

    const actionId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await pool.query(
      `INSERT INTO reagent_actions
       (id, library_id, reagent_id, action, amount, unit, before_stock, after_stock, user_id, note, source)
       VALUES (?, ?, ?, 'create', ?, ?, ?, ?, ?, ?, ?)`,
      [
        actionId,
        libraryId,
        id,
        stockAmount || 0,
        unit || '',
        0,
        stockAmount || 0,
        req.user.id,
        '创建试剂',
        'manual'
      ]
    );
    res.json({ code: 0, message: '创建成功', data: { id } });
  } catch (err) {
    console.error('创建试剂失败:', err);
    res.status(500).json({ code: 500, message: '创建试剂失败' });
  }
});

/** 批量导入试剂（Excel） */
router.post('/import', authMiddleware, upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ code: 400, message: '请选择Excel文件' });
  }

  const defaultLibraryId = req.body.libraryId || '';
  const defaultLibraryName = req.body.libraryName || '';

  try {
    const sheets = xlsx.parse(req.file.path);
    if (!sheets.length || !sheets[0].data || sheets[0].data.length < 2) {
      return res.status(400).json({ code: 400, message: 'Excel内容为空' });
    }

    const [headerRow, ...dataRows] = sheets[0].data;
    const headerMap = {};
    const headerAlias = {
      name: 'name',
      '试剂名称': 'name',
      '名称': 'name',
      unit: 'unit',
      '单位': 'unit',
      stockamount: 'stockAmount',
      '库存量': 'stockAmount',
      '库存': 'stockAmount',
      description: 'description',
      '描述': 'description',
      libraryid: 'libraryId',
      '试剂库id': 'libraryId',
      '库id': 'libraryId',
      libraryname: 'libraryName',
      '试剂库名称': 'libraryName',
      '库名称': 'libraryName'
    };

    headerRow.forEach((h, index) => {
      if (!h) return;
      const key = String(h).trim().toLowerCase();
      if (headerAlias[key]) {
        headerMap[index] = headerAlias[key];
      } else if (headerAlias[h]) {
        headerMap[index] = headerAlias[h];
      }
    });

    const rows = dataRows.map(row => {
      const item = {};
      row.forEach((cell, index) => {
        const field = headerMap[index];
        if (field) item[field] = cell;
      });
      return item;
    });

    const libraryNameSet = new Set();
    rows.forEach(r => {
      if (r.libraryName) libraryNameSet.add(String(r.libraryName).trim());
    });
    if (defaultLibraryName) libraryNameSet.add(String(defaultLibraryName).trim());

    const libraryNameToId = {};
    if (libraryNameSet.size > 0) {
      const names = Array.from(libraryNameSet);
      const [libraries] = await pool.query(
        `SELECT id, name FROM reagent_libraries WHERE name IN (${names.map(() => '?').join(',')})`,
        names
      );
      libraries.forEach(l => { libraryNameToId[l.name] = l.id; });
    }

    const connection = await pool.getConnection();
    const accessCache = {};
    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const errors = [];

    try {
      await connection.beginTransaction();

      for (const row of rows) {
        const name = row.name ? String(row.name).trim() : '';
        const unit = row.unit ? String(row.unit).trim() : '';
        const description = row.description ? String(row.description).trim() : '';
        const amount = parseNumber(row.stockAmount);

        const libraryId = row.libraryId || defaultLibraryId || libraryNameToId[String(row.libraryName || defaultLibraryName || '').trim()];
        if (!name || !libraryId || !unit || amount === null) {
          skippedCount += 1;
          continue;
        }

        if (!accessCache[libraryId]) {
          const hasAccess = await ensureLibraryAccess(libraryId, req.user.id);
          if (!hasAccess) {
            errors.push({ name, libraryId, message: '无权导入该试剂库' });
            skippedCount += 1;
            continue;
          }
          accessCache[libraryId] = true;
        }

        const [existing] = await connection.query(
          'SELECT id, stock_amount, unit, description FROM reagents WHERE library_id = ? AND name = ? FOR UPDATE',
          [libraryId, name]
        );

        if (existing.length > 0) {
          const reagent = existing[0];
          const beforeStock = Number(reagent.stock_amount || 0);
          const afterStock = beforeStock + amount;

          await connection.query(
            `UPDATE reagents SET stock_amount = ?, unit = ?, description = ? WHERE id = ?`,
            [
              afterStock,
              unit || reagent.unit || '',
              description || reagent.description || '',
              reagent.id
            ]
          );

          const actionId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          await connection.query(
            `INSERT INTO reagent_actions
             (id, library_id, reagent_id, action, amount, unit, before_stock, after_stock, user_id, note, source)
             VALUES (?, ?, ?, 'restock', ?, ?, ?, ?, ?, ?, ?)`,
            [
              actionId,
              libraryId,
              reagent.id,
              amount,
              unit || reagent.unit || '',
              beforeStock,
              afterStock,
              req.user.id,
              '批量导入',
              'import'
            ]
          );

          updatedCount += 1;
        } else {
          const id = `reag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          await connection.query(
            `INSERT INTO reagents (id, name, description, unit, stock_amount, created_by, library_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              name,
              description,
              unit,
              amount,
              req.user.id,
              libraryId
            ]
          );

          const actionId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          await connection.query(
            `INSERT INTO reagent_actions
             (id, library_id, reagent_id, action, amount, unit, before_stock, after_stock, user_id, note, source)
             VALUES (?, ?, ?, 'create', ?, ?, ?, ?, ?, ?, ?)`,
            [
              actionId,
              libraryId,
              id,
              amount,
              unit,
              0,
              amount,
              req.user.id,
              '批量导入',
              'import'
            ]
          );

          createdCount += 1;
        }
      }

      await connection.commit();

      res.json({
        code: 0,
        message: '导入完成',
        data: {
          createdCount,
          updatedCount,
          skippedCount,
          errors
        }
      });
    } catch (err) {
      await connection.rollback();
      console.error('批量导入试剂失败:', err);
      res.status(500).json({ code: 500, message: '批量导入试剂失败' });
    } finally {
      connection.release();
    }
  } catch (err) {
    console.error('解析Excel失败:', err);
    res.status(500).json({ code: 500, message: '解析Excel失败' });
  } finally {
    fs.unlink(req.file.path, () => {});
  }
});

/** 获取试剂操作记录 */
router.get('/actions', authMiddleware, async (req, res) => {
  const {
    libraryId,
    reagentId,
    experimentId,
    action,
    startDate,
    endDate,
    page = 1,
    pageSize = 20
  } = req.query;

  if (!libraryId) {
    return res.status(400).json({ code: 400, message: '请选择试剂库' });
  }

  try {
    const hasAccess = await ensureLibraryAccess(libraryId, req.user.id);
    if (!hasAccess) return res.status(403).json({ code: 403, message: '无权查看该试剂库' });

    let whereSql = 'WHERE ra.library_id = ?';
    const params = [libraryId];

    if (reagentId) {
      whereSql += ' AND ra.reagent_id = ?';
      params.push(reagentId);
    }
    if (experimentId) {
      whereSql += ' AND ra.experiment_id = ?';
      params.push(experimentId);
    }
    if (action) {
      whereSql += ' AND ra.action = ?';
      params.push(action);
    }
    if (startDate) {
      whereSql += ' AND ra.created_at >= ?';
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      whereSql += ' AND ra.created_at <= ?';
      params.push(`${endDate} 23:59:59`);
    }

    const offset = (Number(page) - 1) * Number(pageSize);
    const [rows] = await pool.query(
      `SELECT ra.*, r.name AS reagent_name, rl.name AS library_name, u.nickname AS user_name
       FROM reagent_actions ra
       LEFT JOIN reagents r ON ra.reagent_id = r.id
       LEFT JOIN reagent_libraries rl ON ra.library_id = rl.id
       LEFT JOIN users u ON ra.user_id = u.id
       ${whereSql}
       ORDER BY ra.created_at DESC
       LIMIT ? OFFSET ?`,
      params.concat([Number(pageSize), offset])
    );

    const [countRows] = await pool.query(
      `SELECT COUNT(1) AS total FROM reagent_actions ra ${whereSql}`,
      params
    );

    res.json({
      code: 0,
      data: rows.map(r => ({
        id: r.id,
        libraryId: r.library_id,
        libraryName: r.library_name || '',
        reagentId: r.reagent_id,
        reagentName: r.reagent_name || '',
        action: r.action,
        amount: r.amount,
        unit: r.unit,
        beforeStock: r.before_stock,
        afterStock: r.after_stock,
        experimentId: r.experiment_id,
        stepIndex: r.step_index,
        stepName: r.step_name,
        userId: r.user_id,
        userName: r.user_name || '',
        note: r.note || '',
        source: r.source || '',
        createdAt: formatDateTimeLocal(r.created_at)
      })),
      pagination: {
        page: Number(page),
        pageSize: Number(pageSize),
        total: countRows[0]?.total || 0
      }
    });
  } catch (err) {
    console.error('获取试剂操作记录失败:', err);
    res.status(500).json({ code: 500, message: '获取试剂操作记录失败' });
  }
});

/** 导出试剂操作记录 */
router.get('/actions/export', authMiddleware, async (req, res) => {
  const { libraryId, reagentId, experimentId, action, startDate, endDate } = req.query;

  if (!libraryId) {
    return res.status(400).json({ code: 400, message: '请选择试剂库' });
  }

  try {
    const hasAccess = await ensureLibraryAccess(libraryId, req.user.id);
    if (!hasAccess) return res.status(403).json({ code: 403, message: '无权导出该试剂库' });

    let whereSql = 'WHERE ra.library_id = ?';
    const params = [libraryId];

    if (reagentId) {
      whereSql += ' AND ra.reagent_id = ?';
      params.push(reagentId);
    }
    if (experimentId) {
      whereSql += ' AND ra.experiment_id = ?';
      params.push(experimentId);
    }
    if (action) {
      whereSql += ' AND ra.action = ?';
      params.push(action);
    }
    if (startDate) {
      whereSql += ' AND ra.created_at >= ?';
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      whereSql += ' AND ra.created_at <= ?';
      params.push(`${endDate} 23:59:59`);
    }

    const [rows] = await pool.query(
      `SELECT ra.*, r.name AS reagent_name, rl.name AS library_name, u.nickname AS user_name
       FROM reagent_actions ra
       LEFT JOIN reagents r ON ra.reagent_id = r.id
       LEFT JOIN reagent_libraries rl ON ra.library_id = rl.id
       LEFT JOIN users u ON ra.user_id = u.id
       ${whereSql}
       ORDER BY ra.created_at DESC`,
      params
    );

    const excelData = [
      ['试剂库', '试剂', '动作', '用量', '单位', '库存前', '库存后', '实验', '步骤', '操作者', '备注', '来源', '时间','实验名称']
    ];

    rows.forEach(r => {
      excelData.push([
        r.library_name || '（试剂已删除）',
        r.reagent_name || '',
        r.action,
        r.amount,
        r.unit || '',
        r.before_stock,
        r.after_stock,
        r.experiment_id || '',
        r.step_name || (r.step_index !== null && r.step_index !== undefined ? `步骤${r.step_index}` : ''),
        r.user_name || '',
        r.note || '',
        r.source || '',
        formatDateTimeLocal(r.created_at),
        r.experiment_name || '无关联实验'
      ]);
    });

    const buffer = xlsx.build([{ name: '试剂操作记录', data: excelData }]);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=' + encodeURIComponent('试剂操作记录.xlsx'));
    res.send(buffer);
  } catch (err) {
    console.error('导出试剂操作记录失败:', err);
    res.status(500).json({ code: 500, message: '导出试剂操作记录失败' });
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

/** 更新试剂 */
router.put('/:id', authMiddleware, async (req, res) => {
  const { name, description, unit, stockAmount } = req.body;
  if (!unit) return res.status(400).json({ code: 400, message: '单位不能为空' });
  if (stockAmount === null || stockAmount === undefined || stockAmount === '') {
    return res.status(400).json({ code: 400, message: '库存不能为空' });
  }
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