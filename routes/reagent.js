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

function normalizeQueryValue(value) {
  if (value === undefined || value === null) return '';
  const normalized = String(value).trim();
  if (!normalized || normalized === 'undefined' || normalized === 'null') return '';
  return normalized;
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
      WHERE r.library_id = ? AND r.is_deleted = 0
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
      WHERE r.library_id = ? AND r.is_deleted = 0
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
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [existingRows] = await connection.query(
        'SELECT id, stock_amount, unit, description, is_deleted FROM reagents WHERE library_id = ? AND name = ? FOR UPDATE',
        [libraryId, name]
      );

      if (existingRows.length > 0) {
        const reagent = existingRows[0];
        const beforeStock = reagent.is_deleted ? 0 : Number(reagent.stock_amount || 0);
        const addStock = Number(stockAmount) || 0;
        const afterStock = beforeStock + addStock;
        const updateSql = reagent.is_deleted
          ? 'UPDATE reagents SET stock_amount = ?, unit = ?, description = ?, is_deleted = 0, deleted_at = NULL WHERE id = ?'
          : 'UPDATE reagents SET stock_amount = ?, unit = ?, description = ? WHERE id = ?';
        await connection.query(
          updateSql,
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
            addStock,
            unit || reagent.unit || '',
            beforeStock,
            afterStock,
            req.user.id,
            reagent.is_deleted ? '恢复试剂' : '重复试剂自动入库',
            'manual'
          ]
        );

        await connection.commit();
        return res.json({ code: 0, message: '已入库', data: { id: reagent.id } });
      }

      const id = 'reag_' + Date.now();
      await connection.query(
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
      await connection.query(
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
      await connection.commit();
      res.json({ code: 0, message: '创建成功', data: { id } });
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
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
          'SELECT id, stock_amount, unit, description, is_deleted FROM reagents WHERE library_id = ? AND name = ? FOR UPDATE',
          [libraryId, name]
        );

        if (existing.length > 0) {
          const reagent = existing[0];
          const beforeStock = reagent.is_deleted ? 0 : Number(reagent.stock_amount || 0);
          const afterStock = beforeStock + amount;

          const updateSql = reagent.is_deleted
            ? 'UPDATE reagents SET stock_amount = ?, unit = ?, description = ?, is_deleted = 0, deleted_at = NULL WHERE id = ?'
            : 'UPDATE reagents SET stock_amount = ?, unit = ?, description = ? WHERE id = ?';
          await connection.query(
            updateSql,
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
              reagent.is_deleted ? '恢复试剂' : '批量导入',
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
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');

  const libraryId = req.query.libraryId || req.query.library_id;
  const reagentId = req.query.reagentId || req.query.reagent_id;
  const experimentId = req.query.experimentId || req.query.experiment_id;
  const keyword = normalizeQueryValue(req.query.keyword || req.query.search || '');
  const reagentName = normalizeQueryValue(req.query.reagentName || req.query.reagent_name || '');
  const experimentName = normalizeQueryValue(req.query.experimentName || req.query.experiment_name || '');
  const action = normalizeQueryValue(req.query.action);
  const startDate = req.query.startDate || req.query.start_date;
  const endDate = req.query.endDate || req.query.end_date;
  const page = req.query.page || req.query.page_index || 1;
  const pageSize = req.query.pageSize || req.query.page_size || 20;

  // ✅ 调试日志
  // console.log('========== /actions 筛选参数 ==========');
  // console.log('libraryId:', libraryId);
  // console.log('reagentName:', reagentName);
  // console.log('experimentName:', experimentName);
  // console.log('action:', action);

  try {
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSizeNumber = Math.max(1, Number(pageSize) || 20);
    let whereSql = '';
    const params = [];

    if (libraryId) {
      const hasAccess = await ensureLibraryAccess(libraryId, req.user.id);
      if (!hasAccess) return res.status(403).json({ code: 403, message: '无权查看该试剂库' });
      whereSql = 'WHERE ra.library_id = ?';
      params.push(libraryId);
    } else {
      const [libraryRows] = await pool.query(
        'SELECT library_id FROM reagent_library_members WHERE user_id = ?',
        [req.user.id]
      );
      const libraryIds = libraryRows.map(r => r.library_id);
      if (libraryIds.length === 0) {
        return res.json({
          code: 0,
          data: [],
          pagination: { page: pageNumber, pageSize: pageSizeNumber, total: 0 }
        });
      }
      whereSql = `WHERE ra.library_id IN (${libraryIds.map(() => '?').join(',')})`;
      params.push(...libraryIds);
    }

    if (reagentId) {
      whereSql += ' AND ra.reagent_id = ?';
      params.push(reagentId);
    }
    if (experimentId) {
      whereSql += ' AND (ra.experiment_id = ? OR rm.experiment_id = ?)';
      params.push(experimentId, experimentId);
    }
    if (action) {
      whereSql += ' AND ra.action = ?';
      params.push(action);
    }

    // ✅ 核心修复：用子查询代替 LEFT JOIN 过滤
    if (reagentName) {
      whereSql += ' AND ra.reagent_id IN (SELECT id FROM reagents WHERE name LIKE ? AND is_deleted = 0)';
      params.push(`%${reagentName}%`);
      console.log('添加 reagentName 筛选:', reagentName);
    }

    if (experimentName) {
      whereSql += ` AND (
        ra.experiment_id IN (SELECT id FROM experiments WHERE name LIKE ?)
        OR ra.reminder_id IN (
          SELECT rm2.id FROM reminders rm2
          LEFT JOIN experiments e3 ON rm2.experiment_id = e3.id
          WHERE e3.name LIKE ?
        )
      )`;
      params.push(`%${experimentName}%`, `%${experimentName}%`);
      console.log('添加 experimentName 筛选:', experimentName);
    }

    if (keyword) {
      whereSql += ` AND (
        r.name LIKE ? OR
        rl.name LIKE ? OR
        u.nickname LIKE ? OR
        ra.note LIKE ? OR
        ra.step_name LIKE ? OR
        e.name LIKE ? OR
        e2.name LIKE ?
      )`;
      const like = `%${keyword}%`;
      params.push(like, like, like, like, like, like, like);
    }

    if (startDate) {
      whereSql += ' AND ra.created_at >= ?';
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      whereSql += ' AND ra.created_at <= ?';
      params.push(`${endDate} 23:59:59`);
    }

    const offset = (pageNumber - 1) * pageSizeNumber;
    const baseSql = `
      FROM reagent_actions ra
      LEFT JOIN reagents r ON ra.reagent_id = r.id
      LEFT JOIN reagent_libraries rl ON ra.library_id = rl.id
      LEFT JOIN users u ON ra.user_id = u.id
      LEFT JOIN reminders rm ON ra.reminder_id = rm.id
      LEFT JOIN experiments e ON ra.experiment_id = e.id
      LEFT JOIN experiments e2 ON rm.experiment_id = e2.id
      ${whereSql}
    `;

    // ✅ 调试：打印最终 SQL
    console.log('最终 WHERE 条件:', whereSql);
    console.log('参数:', params);

    const [rows] = await pool.query(
      `SELECT ra.*, r.name AS reagent_name, rl.name AS library_name, u.nickname AS user_name,
              COALESCE(ra.experiment_id, rm.experiment_id) AS resolved_experiment_id,
              COALESCE(e.name, e2.name) AS resolved_experiment_name
       ${baseSql}
       ORDER BY ra.created_at DESC
       LIMIT ? OFFSET ?`,
      params.concat([pageSizeNumber, offset])
    );

    console.log('查询结果数量:', rows.length);

    const [countRows] = await pool.query(
      `SELECT COUNT(1) AS total ${baseSql}`,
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
        experimentId: r.resolved_experiment_id || r.experiment_id,
        experimentName: r.resolved_experiment_name || '',
        stepIndex: r.step_index,
        stepName: r.step_name,
        userId: r.user_id,
        userName: r.user_name || '',
        note: r.note || '',
        source: r.source || '',
        createdAt: formatDateTimeLocal(r.created_at)
      })),
      pagination: {
        page: pageNumber,
        pageSize: pageSizeNumber,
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
  const libraryId = req.query.libraryId || req.query.library_id;
  const reagentId = req.query.reagentId || req.query.reagent_id;
  const experimentId = req.query.experimentId || req.query.experiment_id;
  const keyword = normalizeQueryValue(req.query.keyword || req.query.search || '');
  const reagentName = normalizeQueryValue(req.query.reagentName || req.query.reagent_name || '');
  const experimentName = normalizeQueryValue(req.query.experimentName || req.query.experiment_name || '');
  const action = normalizeQueryValue(req.query.action);
  const startDate = req.query.startDate || req.query.start_date;
  const endDate = req.query.endDate || req.query.end_date;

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
      whereSql += ' AND (ra.experiment_id = ? OR rm.experiment_id = ?)';
      params.push(experimentId, experimentId);
    }
    if (action) {
      whereSql += ' AND ra.action = ?';
      params.push(action);
    }
    if (keyword) {
      whereSql += ` AND (
        r.name LIKE ? OR
        rl.name LIKE ? OR
        u.nickname LIKE ? OR
        ra.note LIKE ? OR
        ra.step_name LIKE ? OR
        e.name LIKE ? OR
        e2.name LIKE ?
      )`;
      const like = `%${keyword}%`;
      params.push(like, like, like, like, like, like, like);
    }
    if (reagentName) {
      whereSql += ' AND ra.reagent_id IN (SELECT id FROM reagents WHERE name LIKE ?)';
      params.push(`%${reagentName}%`);
    }
    if (experimentName) {
      whereSql += ` AND (
    ra.experiment_id IN (SELECT id FROM experiments WHERE name LIKE ?)
    OR ra.reminder_id IN (
      SELECT rm2.id FROM reminders rm2
      LEFT JOIN experiments e3 ON rm2.experiment_id = e3.id
      WHERE e3.name LIKE ?
    )
  )`;
  params.push(`%${experimentName}%`, `%${experimentName}%`);
    }
    if (startDate) {
      whereSql += ' AND ra.created_at >= ?';
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      whereSql += ' AND ra.created_at <= ?';
      params.push(`${endDate} 23:59:59`);
    }

    const baseSql = `
      FROM reagent_actions ra
      LEFT JOIN reagents r ON ra.reagent_id = r.id
      LEFT JOIN reagent_libraries rl ON ra.library_id = rl.id
      LEFT JOIN users u ON ra.user_id = u.id
      LEFT JOIN reminders rm ON ra.reminder_id = rm.id
      LEFT JOIN experiments e ON ra.experiment_id = e.id
      LEFT JOIN experiments e2 ON rm.experiment_id = e2.id
      ${whereSql}
    `;

    const [rows] = await pool.query(
      `SELECT ra.*, r.name AS reagent_name, rl.name AS library_name, u.nickname AS user_name,
              COALESCE(ra.experiment_id, rm.experiment_id) AS resolved_experiment_id,
              COALESCE(e.name, e2.name) AS resolved_experiment_name
       ${baseSql}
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
        r.resolved_experiment_id || r.experiment_id || '',
        r.step_name || (r.step_index !== null && r.step_index !== undefined ? `步骤${r.step_index}` : ''),
        r.user_name || '',
        r.note || '',
        r.source || '',
        formatDateTimeLocal(r.created_at),
        r.resolved_experiment_name || '无关联实验'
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
    const [rows] = await pool.query('SELECT * FROM reagents WHERE id = ? AND is_deleted = 0', [req.params.id]);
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
  const connection = await pool.getConnection();
  try {
    // 全局试剂库，废除了仅限创建人删除的限制：任何人都可以删减试剂
    await connection.beginTransaction();
    const [rows] = await connection.query(
      'SELECT id, name, unit, stock_amount, library_id, is_deleted FROM reagents WHERE id = ? FOR UPDATE',
      [req.params.id]
    );
    if (!rows.length || rows[0].is_deleted) {
      await connection.rollback();
      return res.status(404).json({ code: 404, message: '试剂不存在' });
    }

    const reagent = rows[0];
    const beforeStock = Number(reagent.stock_amount || 0);
    await connection.query(
      'UPDATE reagents SET is_deleted = 1, deleted_at = NOW(), stock_amount = 0 WHERE id = ?',
      [req.params.id]
    );

    const actionId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await connection.query(
      `INSERT INTO reagent_actions
       (id, library_id, reagent_id, action, amount, unit, before_stock, after_stock, user_id, note, source)
       VALUES (?, ?, ?, 'adjust', ?, ?, ?, ?, ?, ?, ?)`,
      [
        actionId,
        reagent.library_id,
        reagent.id,
        0,
        reagent.unit || '',
        beforeStock,
        0,
        req.user.id,
        `删除试剂:${reagent.name}`,
        'manual'
      ]
    );

    await connection.commit();
    res.json({ code: 0, message: '删除成功' });
  } catch (err) {
    await connection.rollback();
    console.error('删除试剂失败:', err);
    res.status(500).json({ code: 500, message: '删除试剂失败' });
  } finally {
    connection.release();
  }
});

module.exports = router;