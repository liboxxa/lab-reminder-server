const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');
const xlsx = require('node-xlsx');
const router = express.Router();
// 格式化日期为 YYYY-MM-DD（本地时间）
function formatDateLocal(date) {
  if (!date) return '';
  // MySQL DATE 字段通常是字符串 'YYYY-MM-DD'，直接返回即可
  if (typeof date === 'string' && date.length === 10) return date;

  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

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
// 获取实验列表
router.get('/', authMiddleware, async (req, res) => {
  const { tab = 'ongoing', keyword = '' } = req.query;
  const userId = req.user.id;

  try {
    let sql = `
      SELECT e.*, u.nickname as creator_name,
             g.name as group_name,
             GROUP_CONCAT(s.name) as strain_names
      FROM experiments e
      LEFT JOIN users u ON e.created_by = u.id
      LEFT JOIN groups_table g ON e.group_id = g.id
      LEFT JOIN experiment_strains es ON e.id = es.experiment_id
      LEFT JOIN strains s ON es.strain_id = s.id
      LEFT JOIN group_members gm ON e.group_id = gm.group_id
        AND gm.user_id = ?
      WHERE (e.created_by = ? OR (e.is_shared = 1 AND gm.user_id IS NOT NULL))
    `;
    const params = [userId, userId];

    if (tab === 'ongoing') {
      sql += ' AND e.status = "ongoing"';
    } else if (tab === 'completed') {
      sql += ' AND e.status = "completed"';
    }

    if (keyword) {
      sql += ' AND e.name LIKE ?';
      params.push(`%${keyword}%`);
    }

    sql += ' GROUP BY e.id ORDER BY e.created_at DESC';

    const [experiments] = await pool.query(sql, params);

    // 计算当前天数
    const today = new Date();
    const result = experiments.map(e => {
      const startDate = new Date(e.start_date);
      const diffTime = today - startDate;
      const currentDay = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
      // 新增：判断是否是所有者、获取共享团队名称
      const isOwner = e.created_by === userId;
      const sharedGroupName = e.is_shared === 1 ? (e.group_name || '未知团队') : '';
      return {
        id: e.id,
        name: e.name,
        type: e.type,
        description: e.description,
        status: e.status,
        startDate: formatDateLocal(e.start_date),          // 格式化为 YYYY-MM-DD
        currentDay,
        isShared: e.is_shared === 1,
        // 新增这几个字段传给前端
        sharedGroupName,
        isOwner,
        groupId: e.group_id,
        strainNames: e.strain_names || '',
        createdBy: e.created_by,
        creatorName: e.creator_name,
        createdAt: formatDateTimeLocal(e.created_at)       // 格式化为 YYYY-MM-DD HH:mm
      };
    });

    res.json({
      code: 0,
      data: result
    });
  } catch (error) {
    console.error('获取实验列表失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取实验列表失败'
    });
  }
});
// 导出实验数据为 Excel
router.get('/export', authMiddleware, async (req, res) => {
  const userId = req.user.id;

  try {
    // 1. 查询该用户所有相关实验（自己创建 + 参与共享）
    const [experiments] = await pool.query(`
      SELECT e.name, e.type, e.status, e.start_date,
             u.nickname as creator_name,
             GROUP_CONCAT(s.name) as strain_names
      FROM experiments e
      LEFT JOIN users u ON e.created_by = u.id
      LEFT JOIN experiment_strains es ON e.id = es.experiment_id
      LEFT JOIN strains s ON es.strain_id = s.id
      LEFT JOIN group_members gm ON e.group_id = gm.group_id AND gm.user_id = ?
      WHERE (e.created_by = ? OR (e.is_shared = 1 AND gm.user_id IS NOT NULL))
      GROUP BY e.id
      ORDER BY e.start_date DESC
    `, [userId, userId]);

    // 2. 构建 Excel 数据
    const data = [
      ['实验名称', '类型', '状态', '开始日期', '创建人', '使用菌种'] // 表头
    ];

    experiments.forEach(e => {
      data.push([
        e.name,
        e.type,
        e.status === 'ongoing' ? '进行中' : (e.status === 'completed' ? '已完成' : '已终止'),
        formatDateLocal(e.start_date),
        e.creator_name,
        e.strain_names || '-'
      ]);
    });

    // 3. 生成 Buffer
    const buffer = xlsx.build([{ name: '实验记录', data: data }]);

    // 4. 设置响应头，直接返回文件流
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=experiments.xlsx');
    res.send(buffer);

  } catch (error) {
    console.error('导出失败:', error);
    res.status(500).json({ code: 500, message: '导出失败' });
  }
});
// 获取今日待办
router.get('/today-tasks', authMiddleware, async (req, res) => {
  const userId = req.user.id;

  try {
    const now = new Date();
    // 获取今天的日期字符串（本地时区）
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const todayStr = `${year}-${month}-${day}`;

    console.log('🔍 查询今日待办，今天日期:', todayStr);

    // 获取用户的进行中实验
    const [experiments] = await pool.query(
      `SELECT e.*, GROUP_CONCAT(s.name) as strain_names
       FROM experiments e
       LEFT JOIN experiment_strains es ON e.id = es.experiment_id
       LEFT JOIN strains s ON es.strain_id = s.id
       WHERE e.created_by = ? AND e.status = 'ongoing'
       GROUP BY e.id`,
      [userId]
    );

    console.log(`📋 找到 ${experiments.length} 个进行中的实验`);

    let todayTasks = [];

    for (const exp of experiments) {
      // 获取该实验的提醒
      const [reminders] = await pool.query(
        'SELECT * FROM reminders WHERE experiment_id = ? ORDER BY day_num',
        [exp.id]
      );

      console.log(`  实验 [${exp.name}] 有 ${reminders.length} 个提醒计划`);

      const startDate = new Date(exp.start_date);
      // 确保使用本地时区
      startDate.setHours(0, 0, 0, 0);

      reminders.forEach((reminder, index) => {
        let remindDate = new Date(startDate);

        if (reminder.day_type === 'day') {
          remindDate.setDate(remindDate.getDate() + reminder.day_num);
        } else {
          remindDate.setHours(remindDate.getHours() + reminder.day_num);
        }

        // 格式化提醒日期
        const remindYear = remindDate.getFullYear();
        const remindMonth = String(remindDate.getMonth() + 1).padStart(2, '0');
        const remindDay = String(remindDate.getDate()).padStart(2, '0');
        const remindDateStr = `${remindYear}-${remindMonth}-${remindDay}`;

        console.log(`    提醒 ${index + 1}: ${reminder.day_type === 'day' ? '第' + reminder.day_num + '天' : '第' + reminder.day_num + '小时'}, 日期: ${remindDateStr}, 状态: ${reminder.status}`);

        if (remindDateStr === todayStr && reminder.status === 'pending') {
          console.log(`    ✅ 匹配今天！`);
          todayTasks.push({
            id: `${exp.id}_${reminder.id}`,
            experimentId: exp.id,
            reminderId: reminder.id,
            title: reminder.content,
            experimentName: exp.name,
            strainName: exp.strain_names || '',
            time: reminder.remind_time || '09:00',
            needPhoto: reminder.need_photo === 1,
            status: reminder.status
          });
        }
      });
    }

    console.log(`✅ 今日待办共 ${todayTasks.length} 项`);

    // 按时间排序
    todayTasks.sort((a, b) => a.time.localeCompare(b.time));

    res.json({
      code: 0,
      data: todayTasks
    });
  } catch (error) {
    console.error('获取今日待办失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取今日待办失败'
    });
  }
});

// 获取实验详情
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const [experiments] = await pool.query(
      `SELECT e.*, u.nickname as creator_name
       FROM experiments e
       LEFT JOIN users u ON e.created_by = u.id
       WHERE e.id = ?`,
      [req.params.id]
    );

    if (experiments.length === 0) {
      return res.status(404).json({
        code: 404,
        message: '实验不存在'
      });
    }

    const experiment = experiments[0];

    // 计算当前天数
    const today = new Date();
    const startDate = new Date(experiment.start_date);
    const diffTime = today - startDate;
    const currentDay = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));

    // 获取关联菌种
    const [strains] = await pool.query(
      `SELECT s.* FROM strains s
       JOIN experiment_strains es ON s.id = es.strain_id
       WHERE es.experiment_id = ?`,
      [req.params.id]
    );

    // 获取提醒计划
    const [reminders] = await pool.query(
      'SELECT * FROM reminders WHERE experiment_id = ? ORDER BY day_num',
      [req.params.id]
    );

    // 获取操作日志
    const [logs] = await pool.query(
      `SELECT ol.*, u.nickname as operator_name
       FROM operation_logs ol
       LEFT JOIN users u ON ol.operated_by = u.id
       WHERE ol.experiment_id = ?
       ORDER BY ol.operated_at DESC`,
      [req.params.id]
    );

    // 构建时间线
    const timelineList = reminders.map(reminder => {
      let remindDate = new Date(startDate);
      if (reminder.day_type === 'day') {
        remindDate.setDate(remindDate.getDate() + reminder.day_num);
      } else {
        remindDate.setHours(remindDate.getHours() + reminder.day_num);
      }

      // 获取该提醒的日志
      const reminderLogs = logs.filter(l => l.reminder_id === reminder.id);

      // 判断状态
      let status = reminder.status;
      if (status === 'pending') {
        if (reminder.day_type === 'day' && reminder.day_num <= currentDay) {
          status = 'current';
        }
      }

      return {
        id: reminder.id,
        dayType: reminder.day_type,
        dayNum: reminder.day_num,
        time: reminder.remind_time,
        content: reminder.content,
        needPhoto: reminder.need_photo === 1,
        status,
        date: `${remindDate.getMonth() + 1}-${remindDate.getDate()}`,
        logs: reminderLogs.map(l => {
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
            operatedAt: formatDateTimeLocal(l.operated_at)
          };
        })
      };
    });

    const completedCount = reminders.filter(r => r.status === 'done').length;

    res.json({
      code: 0,
      data: {
        id: experiment.id,
        name: experiment.name,
        type: experiment.type,
        description: experiment.description,
        status: experiment.status,
        startDate: formatDateLocal(experiment.start_date),
        currentDay,
        isShared: experiment.is_shared === 1,
        groupId: experiment.group_id,
        createdBy: experiment.created_by,
        creatorName: experiment.creator_name,
        createdAt: formatDateTimeLocal(experiment.created_at),
        totalReminders: reminders.length,
        completedCount,
        strains: strains.map(s => ({
          id: s.id,
          name: s.name
        })),
        strainNames: strains.map(s => s.name).join('、'),
        timelineList
      }
    });
  } catch (error) {
    console.error('获取实验详情失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取实验详情失败'
    });
  }
});

// 创建实验
router.post('/', authMiddleware, async (req, res) => {
  const {
    name, type, description, templateId, startDate,
    strainIds, reminders, isShared, groupId
  } = req.body;

  if (!name || !startDate) {
    return res.status(400).json({
      code: 400,
      message: '实验名称和开始日期不能为空'
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const experimentId = 'exp_' + Date.now();

    // 创建实验
    await connection.query(
      `INSERT INTO experiments (id, name, type, description, template_id, start_date, is_shared, group_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        experimentId,
        name,
        type || '',
        description || '',
        templateId || null,
        startDate,
        isShared ? 1 : 0,
        groupId || null,
        req.user.id
      ]
    );
    let memberIds = [req.user.id];   // 默认至少包含创建者

    if (isShared && groupId) {
      const [members] = await connection.query(
        'SELECT user_id FROM group_members WHERE group_id = ?',
       [groupId]
      );
      const ids = members.map(m => m.user_id);
     if (ids.length) {
        memberIds = Array.from(new Set(ids.concat(req.user.id))); // 去重
      }
    }
    // 关联菌种
    if (strainIds && strainIds.length > 0) {
      for (const strainId of strainIds) {
        await connection.query(
          'INSERT INTO experiment_strains (experiment_id, strain_id) VALUES (?, ?)',
          [experimentId, strainId]
        );
      }
    }

    // 创建提醒
if (reminders && reminders.length > 0) {
  // 先确定需要提醒的用户（创建者 + 团队其他成员）
  let memberIds = [req.user.id];
  if (isShared && groupId) {
    const [members] = await connection.query(
      'SELECT user_id FROM group_members WHERE group_id = ?',
      [groupId]
    );
    const ids = members.map(m => m.user_id);
    if (ids.length) {
      memberIds = Array.from(new Set(ids.concat(req.user.id)));
    }
  }

  for (const reminder of reminders) {
    const reminderId = 'rem_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);

    await connection.query(
      `INSERT INTO reminders (id, experiment_id, day_type, day_num, remind_time, content, need_photo)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [reminderId, experimentId, reminder.dayType || 'day', reminder.dayNum, reminder.time || '09:00', reminder.content, reminder.needPhoto ? 1 : 0]
    );

    const reminderDate = new Date(startDate);
    if (reminder.dayType === 'day') {
      reminderDate.setDate(reminderDate.getDate() + reminder.dayNum);
      const [hours, minutes] = (reminder.time || '09:00').split(':');
      reminderDate.setHours(parseInt(hours), parseInt(minutes), 0, 0);
    } else {
      reminderDate.setHours(reminderDate.getHours() + reminder.dayNum);
    }

    for (const uid of memberIds) {
      await connection.query(
        `INSERT INTO reminder_queue (user_id, experiment_id, reminder_id, scheduled_time, title, content)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [uid, experimentId, reminderId, reminderDate, `${name} - 实验提醒`, reminder.content]
      );
    }
  }
}

    await connection.commit();

    res.json({
      code: 0,
      message: '创建成功',
      data: { id: experimentId }
    });
  } catch (error) {
    await connection.rollback();
    console.error('创建实验失败:', error);
    res.status(500).json({
      code: 500,
      message: '创建实验失败'
    });
  } finally {
    connection.release();
  }
});

// 更新实验状态
router.put('/:id/status', authMiddleware, async (req, res) => {
  const { status } = req.body;

  if (!['ongoing', 'completed', 'terminated'].includes(status)) {
    return res.status(400).json({
      code: 400,
      message: '无效的状态'
    });
  }

  try {
    await pool.query(
      'UPDATE experiments SET status = ? WHERE id = ? AND created_by = ?',
      [status, req.params.id, req.user.id]
    );

    res.json({
      code: 0,
      message: '状态已更新'
    });
  } catch (error) {
    console.error('更新实验状态失败:', error);
    res.status(500).json({
      code: 500,
      message: '更新实验状态失败'
    });
  }
});

// 完成/跳过提醒任务
router.put('/:id/reminders/:reminderId', authMiddleware, async (req, res) => {
  const { status, content, images } = req.body;

  if (!['done', 'skipped'].includes(status)) {
    return res.status(400).json({
      code: 400,
      message: '无效的状态'
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // 更新提醒状态
    await connection.query(
      'UPDATE reminders SET status = ? WHERE id = ? AND experiment_id = ?',
      [status, req.params.reminderId, req.params.id]
    );

    // 如果是完成并且有内容/图片，添加操作日志
    if (status === 'done' && (content || (images && images.length > 0))) {
      const logId = 'log_' + Date.now();
      await connection.query(
        `INSERT INTO operation_logs (id, experiment_id, reminder_id, content, images, operated_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          logId,
          req.params.id,
          req.params.reminderId,
          content || '完成任务',
          JSON.stringify(images || []),
          req.user.id
        ]
      );
    }

    await connection.commit();

    res.json({
      code: 0,
      message: status === 'done' ? '已完成' : '已跳过'
    });
  } catch (error) {
    await connection.rollback();
    console.error('更新提醒状态失败:', error);
    res.status(500).json({
      code: 500,
      message: '更新提醒状态失败'
    });
  } finally {
    connection.release();
  }
});

// 添加操作日志
router.post('/:id/logs', authMiddleware, async (req, res) => {
  const { reminderId, content, images } = req.body;

  if (!content && (!images || images.length === 0)) {
    return res.status(400).json({
      code: 400,
      message: '请输入内容或添加图片'
    });
  }

  try {
    const logId = 'log_' + Date.now();

    await pool.query(
      `INSERT INTO operation_logs (id, experiment_id, reminder_id, content, images, operated_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        logId,
        req.params.id,
        reminderId || null,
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
    console.error('添加操作日志失败:', error);
    res.status(500).json({
      code: 500,
      message: '添加操作日志失败'
    });
  }
});

// 删除实验
router.delete('/:id', authMiddleware, async (req, res) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // 删除关联数据
    await connection.query('DELETE FROM experiment_strains WHERE experiment_id = ?', [req.params.id]);
    await connection.query('DELETE FROM reminders WHERE experiment_id = ?', [req.params.id]);
    await connection.query('DELETE FROM operation_logs WHERE experiment_id = ?', [req.params.id]);
    await connection.query('DELETE FROM reminder_queue WHERE experiment_id = ?', [req.params.id]);
    
    // 删除实验
    await connection.query(
      'DELETE FROM experiments WHERE id = ? AND created_by = ?',
      [req.params.id, req.user.id]
    );

    await connection.commit();

    res.json({
      code: 0,
      message: '删除成功'
    });
  } catch (error) {
    await connection.rollback();
    console.error('删除实验失败:', error);
    res.status(500).json({
      code: 500,
      message: '删除实验失败'
    });
  } finally {
    connection.release();
  }
});
// 测试推送接口（仅开发环境使用）
router.post('/test-push', authMiddleware, async (req, res) => {
  const { experimentId, reminderId } = req.body;

  try {
    // 获取用户openid
    const [users] = await pool.query(
      'SELECT openid FROM users WHERE id = ?',
      [req.user.id]
    );

    if (users.length === 0) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }

    const openid = users[0].openid;

    // 获取实验信息
    const [experiments] = await pool.query(
      'SELECT name FROM experiments WHERE id = ?',
      [experimentId]
    );

    if (experiments.length === 0) {
      return res.status(404).json({ code: 404, message: '实验不存在' });
    }

    // 获取提醒信息
    const [reminders] = await pool.query(
      'SELECT content FROM reminders WHERE id = ?',
      [reminderId]
    );

    if (reminders.length === 0) {
      return res.status(404).json({ code: 404, message: '提醒不存在' });
    }

    const wechatService = require('../services/wechat');
    
    // 发送测试消息
    const success = await wechatService.sendSubscribeMessage(
      openid,
      process.env.WX_TEMPLATE_ID,
      {
        thing1: { value: experiments[0].name.slice(0, 20) },
        thing2: { value: reminders[0].content.slice(0, 20) },
        time3: { value: new Date().toLocaleString('zh-CN') }
      },
      `/pages/experiment/detail/detail?id=${experimentId}`
    );

    if (success) {
      res.json({ code: 0, message: '推送成功' });
    } else {
      res.status(500).json({ code: 500, message: '推送失败' });
    }
  } catch (error) {
    console.error('测试推送失败:', error);
    res.status(500).json({ code: 500, message: '推送失败' });
  }
});
module.exports = router;
