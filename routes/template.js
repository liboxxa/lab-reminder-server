const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');

const router = express.Router();

// 获取模板列表
router.get('/', authMiddleware, async (req, res) => {
  try {
    // 系统模板
    const systemTemplates = [
      {
        id: 'sys_1',
        name: '涂布培养（标准）',
        type: '涂布培养',
        isSystem: true,
        totalDays: 5,
        stepsCount: 3,
        steps: [
          { dayType: 'day', dayNum: 0, time: '09:00', content: '涂布平板', needPhoto: true },
          { dayType: 'day', dayNum: 3, time: '09:00', content: '检查涂布情况', needPhoto: true },
          { dayType: 'day', dayNum: 5, time: '09:00', content: '观察菌落，准备划线', needPhoto: true }
        ]
      },
      {
        id: 'sys_2',
        name: '甲醇诱导（24h）',
        type: '甲醇诱导',
        isSystem: true,
        totalDays: 1,
        stepsCount: 2,
        steps: [
          { dayType: 'hour', dayNum: 0, time: '09:00', content: '加入甲醇开始诱导', needPhoto: false },
          { dayType: 'hour', dayNum: 24, time: '09:00', content: '取出样品，结束诱导', needPhoto: true }
        ]
      },
      {
        id: 'sys_3',
        name: '划线培养',
        type: '划线培养',
        isSystem: true,
        totalDays: 3,
        stepsCount: 2,
        steps: [
          { dayType: 'day', dayNum: 0, time: '09:00', content: '划线接种', needPhoto: true },
          { dayType: 'day', dayNum: 3, time: '09:00', content: '检查单菌落生长情况', needPhoto: true }
        ]
      },
      {
        id: 'sys_4',
        name: '液体培养（过夜）',
        type: '液体培养',
        isSystem: true,
        totalDays: 1,
        stepsCount: 2,
        steps: [
          { dayType: 'hour', dayNum: 0, time: '18:00', content: '接种液体培养基', needPhoto: false },
          { dayType: 'hour', dayNum: 16, time: '10:00', content: '检查OD值，收菌或传代', needPhoto: false }
        ]
      },
      {
        id: 'sys_5',
        name: '转化实验',
        type: '转化实验',
        isSystem: true,
        totalDays: 2,
        stepsCount: 3,
        steps: [
          { dayType: 'day', dayNum: 0, time: '09:00', content: '转化操作，涂板', needPhoto: true },
          { dayType: 'day', dayNum: 1, time: '09:00', content: '检查转化子', needPhoto: true },
          { dayType: 'day', dayNum: 2, time: '09:00', content: '挑取单克隆，接种', needPhoto: true }
        ]
      }
    ];

    // 用户自定义模板
    const [userTemplates] = await pool.query(
      'SELECT * FROM templates WHERE created_by = ? ORDER BY created_at DESC',
      [req.user.id]
    );

    const myTemplates = userTemplates.map(t => {
      // 安全地处理 steps 字段
      let steps = [];
      if (t.steps) {
        if (typeof t.steps === 'string') {
          try {
            steps = JSON.parse(t.steps);
          } catch (e) {
            console.error('解析模板steps失败:', e);
            steps = [];
          }
        } else {
          steps = t.steps;
        }
      }

      return {
        id: t.id,
        name: t.name,
        type: t.type,
        isSystem: false,
        totalDays: t.total_days,
        stepsCount: steps.length,
        steps: steps
      };
    });

    res.json({
      code: 0,
      data: {
        systemTemplates,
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

// 获取模板详情
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    // 检查是否是系统模板
    if (req.params.id.startsWith('sys_')) {
      return res.json({
        code: 0,
        message: '请从列表获取系统模板'
      });
    }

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

    const template = templates[0];

    // 安全处理 steps
    let steps = [];
    if (template.steps) {
      if (typeof template.steps === 'string') {
        try {
          steps = JSON.parse(template.steps);
        } catch (e) {
          console.error('解析steps失败:', e);
        }
      } else {
        steps = template.steps;
      }
    }

    res.json({
      code: 0,
      data: {
        id: template.id,
        name: template.name,
        type: template.type,
        isSystem: false,
        totalDays: template.total_days,
        steps: steps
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

// 创建模板
router.post('/', authMiddleware, async (req, res) => {
  const { name, type, steps } = req.body;

  if (!name) {
    return res.status(400).json({
      code: 400,
      message: '模板名称不能为空'
    });
  }

  if (!steps || steps.length === 0) {
    return res.status(400).json({
      code: 400,
      message: '请至少添加一个步骤'
    });
  }

  try {
    const templateId = 'tpl_' + Date.now();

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
        templateId,
        name,
        type || '',
        JSON.stringify(steps),
        totalDays,
        req.user.id
      ]
    );

    res.json({
      code: 0,
      message: '创建成功',
      data: { id: templateId }
    });
  } catch (error) {
    console.error('创建模板失败:', error);
    res.status(500).json({
      code: 500,
      message: '创建模板失败'
    });
  }
});

// 更新模板
router.put('/:id', authMiddleware, async (req, res) => {
  const { name, type, steps } = req.body;

  try {
    // 计算总天数
    let totalDays = 0;
    if (steps) {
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
      message: '更新成功'
    });
  } catch (error) {
    console.error('更新模板失败:', error);
    res.status(500).json({
      code: 500,
      message: '更新模板失败'
    });
  }
});

// 删除模板
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM templates WHERE id = ? AND created_by = ?',
      [req.params.id, req.user.id]
    );

    res.json({
      code: 0,
      message: '删除成功'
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
