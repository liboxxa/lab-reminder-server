const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');

const router = express.Router();

// 获取菌种列表
// 获取菌种列表
router.get('/', authMiddleware, async (req, res) => {
  const { tab = 'all', keyword = '' } = req.query;
  const userId = req.user.id;

  try {
    let sql = `
      SELECT s.*, u.nickname as creator_name 
      FROM strains s
      LEFT JOIN users u ON s.created_by = u.id
      WHERE 1=1
    `;
    const params = [];

    if (tab === 'mine') {
      sql += ' AND s.created_by = ?';
      params.push(userId);
    } else if (tab === 'shared') {
      sql += ' AND s.is_shared = 1';
    } else {
      sql += ' AND (s.created_by = ? OR s.is_shared = 1)';
      params.push(userId);
    }

    if (keyword) {
      sql += ' AND s.name LIKE ?';
      params.push(`%${keyword}%`);
    }

    sql += ' ORDER BY s.created_at DESC';

    const [strains] = await pool.query(sql, params);

    res.json({
      code: 0,
      data: strains.map(s => {
        // 安全地处理 conditions 字段
        let conditions = {};
        if (s.conditions) {
          // 如果已经是对象，直接使用；如果是字符串，才解析
          if (typeof s.conditions === 'string') {
            try {
              conditions = JSON.parse(s.conditions);
            } catch (e) {
              console.error('解析 conditions 失败:', e);
              conditions = {};
            }
          } else {
            conditions = s.conditions;
          }
        }

        return {
          id: s.id,
          name: s.name,
          description: s.description,
          source: s.source,
          storageLocation: s.storage_location,
          conditions: conditions,
          isShared: s.is_shared === 1,
          groupId: s.group_id,
          createdBy: s.created_by,
          creatorName: s.creator_name,
          createdAt: s.created_at
        };
      })
    });
  } catch (error) {
    console.error('获取菌种列表失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取菌种列表失败'
    });
  }
});

// 获取菌种详情
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const [strains] = await pool.query(
      'SELECT * FROM strains WHERE id = ?',
      [req.params.id]
    );

    if (strains.length === 0) {
      return res.status(404).json({
        code: 404,
        message: '菌种不存在'
      });
    }

    const strain = strains[0];

    // 安全地处理 conditions
    let conditions = {};
    if (strain.conditions) {
      if (typeof strain.conditions === 'string') {
        try {
          conditions = JSON.parse(strain.conditions);
        } catch (e) {
          console.error('解析 conditions 失败:', e);
        }
      } else {
        conditions = strain.conditions;
      }
    }

    // 获取操作日志
    const [logs] = await pool.query(
      `SELECT ol.*, u.nickname as operator_name 
       FROM operation_logs ol
       LEFT JOIN users u ON ol.operated_by = u.id
       WHERE ol.strain_id = ?
       ORDER BY ol.operated_at DESC`,
      [req.params.id]
    );

    // 获取关联实验
    const [experiments] = await pool.query(
      `SELECT e.* FROM experiments e
       JOIN experiment_strains es ON e.id = es.experiment_id
       WHERE es.strain_id = ?
       ORDER BY e.created_at DESC`,
      [req.params.id]
    );

    res.json({
      code: 0,
      data: {
        id: strain.id,
        name: strain.name,
        description: strain.description,
        source: strain.source,
        storageLocation: strain.storage_location,
        conditions: conditions,
        isShared: strain.is_shared === 1,
        groupId: strain.group_id,
        createdBy: strain.created_by,
        createdAt: strain.created_at,
        operationLogs: logs.map(l => {
          // 安全处理 images
          let images = [];
          if (l.images) {
            if (typeof l.images === 'string') {
              try {
                images = JSON.parse(l.images);
              } catch (e) {
                console.error('解析 images 失败:', e);
              }
            } else {
              images = l.images;
            }
          }
          
          return {
            id: l.id,
            content: l.content,
            images: images,
            operatedBy: l.operated_by,
            operatorName: l.operator_name,
            operatedAt: l.operated_at
          };
        }),
        relatedExperiments: experiments.map(e => ({
          id: e.id,
          name: e.name,
          status: e.status,
          startDate: e.start_date
        }))
      }
    });
  } catch (error) {
    console.error('获取菌种详情失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取菌种详情失败'
    });
  }
});

// 创建菌种
router.post('/', authMiddleware, async (req, res) => {
  const { name, description, source, storageLocation, conditions, isShared, groupId } = req.body;

  if (!name) {
    return res.status(400).json({
      code: 400,
      message: '菌种名称不能为空'
    });
  }

  try {
    const strainId = 'strain_' + Date.now();

    await pool.query(
      `INSERT INTO strains (id, name, description, source, storage_location, conditions, is_shared, group_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        strainId,
        name,
        description || '',
        source || '',
        storageLocation || '',
        JSON.stringify(conditions || {}),
        isShared ? 1 : 0,
        groupId || null,
        req.user.id
      ]
    );

    res.json({
      code: 0,
      message: '创建成功',
      data: { id: strainId }
    });
  } catch (error) {
    console.error('创建菌种失败:', error);
    res.status(500).json({
      code: 500,
      message: '创建菌种失败'
    });
  }
});

// 更新菌种
router.put('/:id', authMiddleware, async (req, res) => {
  const { name, description, source, storageLocation, conditions, isShared, groupId } = req.body;

  try {
    await pool.query(
      `UPDATE strains SET 
        name = ?, description = ?, source = ?, storage_location = ?, 
        conditions = ?, is_shared = ?, group_id = ?
       WHERE id = ? AND created_by = ?`,
      [
        name,
        description || '',
        source || '',
        storageLocation || '',
        JSON.stringify(conditions || {}),
        isShared ? 1 : 0,
        groupId || null,
        req.params.id,
        req.user.id
      ]
    );

    res.json({
      code: 0,
      message: '更新成功'
    });
  } catch (error) {
    console.error('更新菌种失败:', error);
    res.status(500).json({
      code: 500,
      message: '更新菌种失败'
    });
  }
});

// 删除菌种
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM strains WHERE id = ? AND created_by = ?',
      [req.params.id, req.user.id]
    );

    res.json({
      code: 0,
      message: '删除成功'
    });
  } catch (error) {
    console.error('删除菌种失败:', error);
    res.status(500).json({
      code: 500,
      message: '删除菌种失败'
    });
  }
});

// 添加操作记录
router.post('/:id/logs', authMiddleware, async (req, res) => {
  const { content, images } = req.body;

  if (!content && (!images || images.length === 0)) {
    return res.status(400).json({
      code: 400,
      message: '请输入内容或添加图片'
    });
  }

  try {
    const logId = 'log_' + Date.now();

    await pool.query(
      `INSERT INTO operation_logs (id, strain_id, content, images, operated_by)
       VALUES (?, ?, ?, ?, ?)`,
      [
        logId,
        req.params.id,
        content || '',
        JSON.stringify(images || []),
        req.user.id
      ]
    );

    res.json({
      code: 0,
      message: '记录已保存',
      data: { id: logId }
    });
  } catch (error) {
    console.error('添加操作记录失败:', error);
    res.status(500).json({
      code: 500,
      message: '添加操作记录失败'
    });
  }
});

module.exports = router;
