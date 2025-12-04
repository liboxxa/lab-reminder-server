// routes/template.js
const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');

const router = express.Router();

/**
 * 获取模板列表（只返回当前用户自定义模板）
 * 实验类型 type 由用户在创建模板时填写
 */
router.get('/', authMiddleware, async (req, res) => {
  try {
    const [userTemplates] = await pool.query(
      'SELECT * FROM templates WHERE created_by = ? ORDER BY created_at DESC',
      [req.user.id]
    );

    const myTemplates = userTemplates.map(t => {
      let steps = [];
      if (t.steps) {
        if (typeof t.steps === 'string') {
          try {
            steps = JSON.parse(t.steps);
          } catch (e) {
            console.error('解析模板steps失败:', e, 'template id:', t.id);
            steps = [];
          }
        } else if (Array.isArray(t.steps)) {
          steps = t.steps;
        } else {
          try {
            steps = JSON.parse(JSON.stringify(t.steps));
          } catch (e) {
            steps = [];
          }
        }
      }

      return {
        id: t.id,
        name: t.name,
        type: t.type,
        isSystem: false,
        totalDays: t.total_days,
        stepsCount: steps.length,
        steps
      };
    });

    res.json({
      code: 0,
      data: {
        systemTemplates: [],  // 不再使用系统预设模板
        myTemplates
      }
    });
  } catch (error) {
    console.error('获取模板列表失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取模板列表失败'
    });
  }
});

/** 获取模板详情 */
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const [templates] = await pool.query(
      'SELECT * FROM templates WHERE id = ?',
      [req.params.id]
    );

    if (templates.length === 0) {
      return res.status(404).json({
        code: 404,
        message: '模板不存在'
      });
    }

    const t = templates[0];
    let steps = [];
    if (t.steps) {
      if (typeof t.steps === 'string') {
        try {
          steps = JSON.parse(t.steps);
        } catch (e) {
          console.error('解析模板steps失败:', e, 'template id:', t.id);
          steps = [];
        }
      } else if (Array.isArray(t.steps)) {
        steps = t.steps;
      } else {
        try {
          steps = JSON.parse(JSON.stringify(t.steps));
        } catch (e) {
          steps = [];
        }
      }
    }

    res.json({
      code: 0,
      data: {
        id: t.id,
        name: t.name,
        type: t.type,
        isSystem: false,
        totalDays: t.total_days,
        steps
      }
    });
  } catch (error) {
    console.error('获取模板详情失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取模板详情失败'
    });
  }
});

/** 创建模板 */
router.post('/', authMiddleware, async (req, res) => {
  const { name, type, steps } = req.body;

  if (!name) {
    return res.status(400).json({
      code: 400,
      message: '模板名称不能为空'
    });
  }

  if (!steps || !steps.length) {
    return res.status(400).json({
      code: 400,
      message: '请至少添加一个步骤'
    });
  }

  try {
    const tplId = 'tpl_' + Date.now();

    // 计算总天数
    let totalDays = 0;
    steps.forEach(step => {
      if (step.dayType === 'day' && step.dayNum > totalDays) {
        totalDays = step.dayNum;
      } else if (step.dayType === 'hour') {
        const days = Math.ceil(step.dayNum / 24);
        if (days > totalDays) totalDays = days;
      }
    });

    await pool.query(
      `INSERT INTO templates (id, name, type, steps, total_days, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        tplId,
        name,
        type || '',
        JSON.stringify(steps),
        totalDays,
        req.user.id
      ]
    );

    res.json({
      code: 0,
      message: '创建模板成功',
      data: { id: tplId }
    });
  } catch (error) {
    console.error('创建模板失败:', error);
    res.status(500).json({
      code: 500,
      message: '创建模板失败'
    });
  }
});

/** 更新模板 */
router.put('/:id', authMiddleware, async (req, res) => {
  const { name, type, steps } = req.body;

  try {
    let totalDays = 0;
    if (steps && steps.length) {
      steps.forEach(step => {
        if (step.dayType === 'day' && step.dayNum > totalDays) {
          totalDays = step.dayNum;
        } else if (step.dayType === 'hour') {
          const days = Math.ceil(step.dayNum / 24);
          if (days > totalDays) totalDays = days;
        }
      });
    }

    await pool.query(
      `UPDATE templates SET name = ?, type = ?, steps = ?, total_days = ?
       WHERE id = ? AND created_by = ?`,
      [
        name,
        type || '',
        JSON.stringify(steps || []),
        totalDays,
        req.params.id,
        req.user.id
      ]
    );

    res.json({
      code: 0,
      message: '更新模板成功'
    });
  } catch (error) {
    console.error('更新模板失败:', error);
    res.status(500).json({
      code: 500,
      message: '更新模板失败'
    });
  }
});

/** 删除模板 */
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM templates WHERE id = ? AND created_by = ?',
      [req.params.id, req.user.id]
    );

    res.json({
      code: 0,
      message: '删除模板成功'
    });
  } catch (error) {
    console.error('删除模板失败:', error);
    res.status(500).json({
      code: 500,
      message: '删除模板失败'
    });
  }
});

module.exports = router;