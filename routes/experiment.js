const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');
const xlsx = require('node-xlsx');
const router = express.Router();

// 格式化日期为 YYYY-MM-DD（本地时间）
function formatDateLocal(date) {
  if (!date) return '';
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

function normalizeAmountUnit(amountValue, unitValue) {
  let amount = null;
  let unit = unitValue || '';
  if (typeof amountValue === 'number') {
    amount = amountValue;
  } else if (typeof amountValue === 'string') {
    const match = amountValue.trim().match(/^\s*([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z%u]+)?\s*$/);
    if (match) {
      amount = parseFloat(match[1]);
      if (!unit && match[2]) unit = match[2];
    }
  }
  return { amount, unit };
}

function coerceReagentUsages(rawValue) {
  if (!rawValue) return [];
  if (typeof rawValue === 'string') {
    try {
      return JSON.parse(rawValue);
    } catch (err) {
      return [];
    }
  }
  return rawValue;
}

function normalizeUsageList(rawValue) {
  const normalized = coerceReagentUsages(rawValue);
  if (Array.isArray(normalized)) return normalized;
  if (!normalized || typeof normalized !== 'object') return [];
  return normalized.reagentUsages || normalized.usages || normalized.items || normalized.steps || normalized.data || [];
}

function parseRawTextUsages(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const parts = rawText.split(/\n|;|；/).map(p => p.trim()).filter(Boolean);
  const results = [];
  for (const part of parts) {
    const cleaned = part.replace(/^试剂[:：\s]*/i, '').trim();
    const match = cleaned.match(/^\s*([^0-9]+?)\s*([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z%u]+)?\s*$/);
    if (!match) {
      results.push({ name: cleaned, amount: null, unit: '' });
      continue;
    }
    results.push({
      name: match[1].trim(),
      amount: parseFloat(match[2]),
      unit: match[3] || ''
    });
  }
  return results;
}

// 简化版试剂校验：兼容前端正常传参，不做复杂误判
function validateReagentUsages(usageList) {
  const errors = [];
  // 允许不填试剂数据
  if (!usageList || usageList.length === 0) return errors;

  for (const usage of usageList) {
    if (!usage) continue;
    // 只要有试剂名称/ID + 有效用量+单位，就通过
    const hasName = !!usage.name || !!usage.reagentName || !!usage.reagentId;
    const { amount, unit } = normalizeAmountUnit(usage.amount, usage.unit);
    const validAmount = amount !== null && amount > 0;
    const validUnit = !!unit;

    if (!hasName || !validAmount || !validUnit) {
      errors.push({ message: '试剂名称和用量不能为空' });
    }
  }
  return errors;
}

function flattenReagentUsages(reagentUsages) {
  let list = normalizeUsageList(reagentUsages);
  if (!Array.isArray(list)) return [];
  const results = [];
  for (const item of list) {
    if (!item) continue;
    const stepIndex = item.stepIndex ?? item.step_index ?? item.index ?? null;
    const stepName = item.stepName ?? item.step_name ?? item.name ?? null;
    const libraryId = item.libraryId ?? item.library_id ?? null;
    const source = item.source || null;
    const subList = item.reagents || item.usages || item.items || item.reagentUsages;
    if (Array.isArray(subList)) {
      for (const usage of subList) {
        if (!usage) continue;
        results.push({
          libraryId: usage.libraryId || usage.library_id || libraryId,
          reagentId: usage.reagentId || usage.reagent_id || usage.id,
          name: usage.name || usage.reagentName || usage.text || usage.reagentText,
          amount: usage.amount || usage.usageAmount || usage.usedAmount,
          unit: usage.unit,
          source: usage.source || source || ((usage.reagentId || usage.id) ? 'picker' : 'text'),
          stepIndex: usage.stepIndex ?? usage.step_index ?? stepIndex,
          stepName: usage.stepName ?? usage.step_name ?? stepName,
          note: usage.note || ''
        });
      }
      continue;
    }
    results.push({
      libraryId,
      reagentId: item.reagentId || item.reagent_id || item.id,
      name: item.name || item.reagentName || item.text || item.reagentText,
      amount: item.amount || item.usageAmount || item.usedAmount,
      unit: item.unit,
      source: item.source || ((item.reagentId || item.id) ? 'picker' : 'text'),
      stepIndex,
      stepName,
      note: item.note || ''
    });
  }
  return results.filter(r => r.libraryId || r.reagentId || r.name);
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
    const today = new Date();
    const result = experiments.map(e => {
      const startDate = new Date(e.start_date);
      const diffTime = today - startDate;
      const currentDay = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
      const isOwner = e.created_by === userId;
      const sharedGroupName = e.is_shared === 1 ? (e.group_name || '未知团队') : '';
      return {
        id: e.id,
        name: e.name,
        type: e.type,
        description: e.description,
        status: e.status,
        startDate: formatDateLocal(e.start_date),
        currentDay,
        isShared: e.is_shared === 1,
        sharedGroupName,
        isOwner,
        groupId: e.group_id,
        strainNames: e.strain_names || '',
        createdBy: e.created_by,
        creatorName: e.creator_name,
        createdAt: formatDateTimeLocal(e.created_at)
      };
    });
    res.json({ code: 0, data: result });
  } catch (error) {
    console.error('获取实验列表失败:', error);
    res.status(500).json({ code: 500, message: '获取实验列表失败' });
  }
});

// 导出实验数据为 Excel
router.get('/export', authMiddleware, async (req, res) => {
  const userId = req.user.id;
  try {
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
    const data = [['实验名称', '类型', '状态', '开始日期', '创建人', '使用菌种']];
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
    const buffer = xlsx.build([{ name: '实验记录', data: data }]);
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
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const todayStr = `${year}-${month}-${day}`;
    const [experiments] = await pool.query(
      `SELECT e.*, GROUP_CONCAT(s.name) as strain_names
       FROM experiments e
       LEFT JOIN experiment_strains es ON e.id = es.experiment_id
       LEFT JOIN strains s ON es.strain_id = s.id
       WHERE e.created_by = ? AND e.status = 'ongoing'
       GROUP BY e.id`,
      [userId]
    );
    let todayTasks = [];
    for (const exp of experiments) {
      const [reminders] = await pool.query(
        'SELECT * FROM reminders WHERE experiment_id = ? ORDER BY day_num',
        [exp.id]
      );
      const startDate = new Date(exp.start_date);
      startDate.setHours(0, 0, 0, 0);
      reminders.forEach((reminder, index) => {
        let remindDate = new Date(startDate);
        if (reminder.day_type === 'day') {
          remindDate.setDate(remindDate.getDate() + reminder.day_num);
        } else {
          remindDate.setHours(remindDate.getHours() + reminder.day_num);
        }
        const remindYear = remindDate.getFullYear();
        const remindMonth = String(remindDate.getMonth() + 1).padStart(2, '0');
        const remindDay = String(remindDate.getDate()).padStart(2, '0');
        const remindDateStr = `${remindYear}-${remindMonth}-${remindDay}`;
        if (remindDateStr === todayStr && reminder.status === 'pending') {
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
    todayTasks.sort((a, b) => a.time.localeCompare(b.time));
    res.json({ code: 0, data: todayTasks });
  } catch (error) {
    console.error('获取今日待办失败:', error);
    res.status(500).json({ code: 500, message: '获取今日待办失败' });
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
      return res.status(404).json({ code: 404, message: '实验不存在' });
    }
    const experiment = experiments[0];
    const today = new Date();
    const startDate = new Date(experiment.start_date);
    const diffTime = today - startDate;
    const currentDay = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
    const [strains] = await pool.query(
      `SELECT s.* FROM strains s
       JOIN experiment_strains es ON s.id = es.strain_id
       WHERE es.experiment_id = ?`,
      [req.params.id]
    );
    const [reminders] = await pool.query(
      'SELECT * FROM reminders WHERE experiment_id = ? ORDER BY day_num',
      [req.params.id]
    );
    const [logs] = await pool.query(
      `SELECT ol.*, u.nickname as operator_name
       FROM operation_logs ol
       LEFT JOIN users u ON ol.operated_by = u.id
       WHERE ol.experiment_id = ?
       ORDER BY ol.operated_at DESC`,
      [req.params.id]
    );
    const timelineList = reminders.map(reminder => {
      let remindDate = new Date(startDate);
      if (reminder.day_type === 'day') {
        remindDate.setDate(remindDate.getDate() + reminder.day_num);
      } else {
        remindDate.setHours(remindDate.getHours() + reminder.day_num);
      }
      const reminderLogs = logs.filter(l => l.reminder_id === reminder.id);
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
        strains: strains.map(s => ({ id: s.id, name: s.name })),
        strainNames: strains.map(s => s.name).join('、'),
        timelineList
      }
    });
  } catch (error) {
    console.error('获取实验详情失败:', error);
    res.status(500).json({ code: 500, message: '获取实验详情失败' });
  }
});

// 创建实验接口
router.post('/', authMiddleware, async (req, res) => {
  const {
    name, type, description, templateId, startDate,
    strainIds, reminders, isShared, groupId, reagentUsages
  } = req.body;

  // 调试日志：查看前端传的试剂数据
  console.log('🔍 前端传入试剂数据:', JSON.stringify(reagentUsages, null, 2));

  if (!name || !startDate) {
    return res.status(400).json({
      code: 400,
      message: '实验名称和开始日期不能为空'
    });
  }

  const usageListForCheck = normalizeUsageList(reagentUsages);
  console.log('🔍 解析后的试剂数据:', JSON.stringify(usageListForCheck, null, 2));
  
  const usageErrors = validateReagentUsages(usageListForCheck);
  console.log('🔍 试剂校验错误:', usageErrors);
  
  if (usageErrors.length > 0) {
    return res.status(400).json({
      code: 400,
      message: '请填写试剂名称和用量（包含单位）'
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

    // 关联菌种
    if (strainIds && strainIds.length > 0) {
      for (const strainId of strainIds) {
        await connection.query(
          'INSERT INTO experiment_strains (experiment_id, strain_id) VALUES (?, ?)',
          [experimentId, strainId]
        );
      }
    }

    // 创建提醒（修复了reminderRow未定义的问题）
    if (reminders && reminders.length > 0) {
      // 把试剂数据扁平化，方便按步骤匹配
      const flatUsages = flattenReagentUsages(reagentUsages || []);

      for (let i = 0; i < reminders.length; i++) {
        const reminder = reminders[i];
        const reminderId = 'rem_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
        
        // 匹配当前步骤的试剂：优先按stepIndex匹配，再按stepName匹配
        const reminderUsages = flatUsages.filter(u => {
          if (u.stepIndex === i) return true;
          if (u.stepName === reminder.content) return true;
          return false;
        });

        await connection.query(
          `INSERT INTO reminders (id, experiment_id, day_type, day_num, remind_time, content, need_photo, reagent_usages)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            reminderId,
            experimentId,
            reminder.dayType || 'day',
            reminder.dayNum,
            reminder.time || '09:00',
            reminder.content,
            reminder.needPhoto ? 1 : 0,
            reminderUsages.length > 0 ? JSON.stringify(reminderUsages) : null
          ]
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
    return res.status(400).json({ code: 400, message: '无效的状态' });
  }
  try {
    await pool.query(
      'UPDATE experiments SET status = ? WHERE id = ? AND created_by = ?',
      [status, req.params.id, req.user.id]
    );
    res.json({ code: 0, message: '状态已更新' });
  } catch (error) {
    console.error('更新实验状态失败:', error);
    res.status(500).json({ code: 500, message: '更新实验状态失败' });
  }
});

// 完成/跳过提醒任务（重点修复stepIndex未定义问题）
router.put('/:id/reminders/:reminderId', authMiddleware, async (req, res) => {
  console.log('🚀🚀🚀 收到完成请求 - 开始处理');
  console.log('请求参数:', {
    experimentId: req.params.id,
    reminderId: req.params.reminderId,
    userId: req.user.id
  });
  console.log('请求体:', JSON.stringify(req.body, null, 2));

  const { status, content, images, reagentUsages } = req.body;

  if (!['done', 'skipped'].includes(status)) {
    console.log('❌ 状态无效:', status);
    return res.status(400).json({
      code: 400,
      message: '无效的状态'
    });
  }

  console.log('✅ 状态验证通过，开始数据库操作');

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [reminderRows] = await connection.query(
      'SELECT status, reagent_usages, content FROM reminders WHERE id = ? AND experiment_id = ? FOR UPDATE',
      [req.params.reminderId, req.params.id]
    );

    if (!reminderRows.length) {
      await connection.rollback();
      return res.status(404).json({ code: 404, message: '提醒不存在' });
    }

    const reminderRow = reminderRows[0];
    const wasDone = reminderRow.status === 'done';
    let alreadyDeducted = false;

    if (status === 'done') {
      const [actionRows] = await connection.query(
        'SELECT id FROM reagent_actions WHERE reminder_id = ? LIMIT 1',
        [req.params.reminderId]
      );
      alreadyDeducted = actionRows.length > 0;
    }

    if (status === 'done' && !alreadyDeducted) {
      const usageList = normalizeUsageList(reagentUsages || reminderRow.reagent_usages || []);
      console.log('Normalized usage list:', JSON.stringify(usageList, null, 2));
      console.log('完成步骤使用列表:', usageList);
      const expandedUsages = [];

      for (const usage of usageList) {
        if (!usage) continue;
        
        // ✅ 修复：定义stepIndex变量（之前未定义导致报错）
        const stepIndex = usage.stepIndex ?? usage.step_index ?? null;
        const libraryId = usage.libraryId || usage.library_id || null;
        const stepName = usage.stepName || usage.step_name || reminderRow.content || '';
        const source = usage.source || (usage.reagentId ? 'picker' : 'text');

        if (source === 'text' && !usage.reagentId) {
          const rawText = usage.rawText || usage.text || usage.reagentText || '';
          const parsedItems = parseRawTextUsages(rawText);
          if (parsedItems.length === 0 && (usage.name || usage.reagentName)) {
            parsedItems.push({
              name: usage.name || usage.reagentName,
              amount: usage.amount || null,
              unit: usage.unit || ''
            });
          }
          for (const item of parsedItems) {
            expandedUsages.push({
              libraryId,
              reagentId: null,
              name: item.name || usage.name || usage.reagentName || '',
              amount: item.amount ?? usage.amount,
              unit: item.unit || usage.unit || '',
              source: 'text',
              stepIndex, // ✅ 使用已定义的stepIndex
              stepName,
              note: usage.note || ''
            });
          }
        } else {
          expandedUsages.push({
            libraryId,
            reagentId: usage.reagentId || usage.reagent_id || usage.id,
            name: usage.name || usage.reagentName || '',
            amount: usage.amount || usage.usageAmount || usage.usedAmount,
            unit: usage.unit || '',
            source: source || 'picker',
            stepIndex, // ✅ 使用已定义的stepIndex
            stepName,
            note: usage.note || ''
          });
        }
      }

      if (expandedUsages.length > 0) {
        console.log('Start processing usages, count:', expandedUsages.length);
        console.log('完成步骤展开后试剂:', expandedUsages);
        const libraryIds = Array.from(new Set(expandedUsages.map(u => u.libraryId).filter(Boolean)));
        for (const libraryId of libraryIds) {
          const [membership] = await connection.query(
            'SELECT id FROM reagent_library_members WHERE library_id = ? AND user_id = ?',
            [libraryId, req.user.id]
          );
          if (!membership.length) {
            await connection.rollback();
            return res.status(403).json({ code: 403, message: '您未加入该试剂库，无权操作' });
          }
        }

        const missing = [];
        const outOfStock = [];
        const usageRecords = [];

        for (const usage of expandedUsages) {
          console.log('Processing usage:', {
            name: usage.name,
            reagentId: usage.reagentId,
            libraryId: usage.libraryId,
            amount: usage.amount,
            unit: usage.unit,
            source: usage.source
          });
          let libraryId = usage.libraryId;
          const source = usage.source || (usage.reagentId ? 'picker' : 'text');
          const { amount, unit } = normalizeAmountUnit(usage.amount, usage.unit);

          if (!libraryId && usage.reagentId) {
            const [reagentRows] = await connection.query(
              'SELECT id, name, library_id FROM reagents WHERE id = ?',
              [usage.reagentId]
            );
            if (reagentRows.length > 0) {
              libraryId = reagentRows[0].library_id;
              if (!usage.name) usage.name = reagentRows[0].name;
            }
          }

          if (!libraryId && usage.name) {
            const [matchRows] = await connection.query(
              `SELECT r.id, r.library_id
               FROM reagents r
               JOIN reagent_library_members m ON r.library_id = m.library_id
               WHERE m.user_id = ? AND r.name = ?`,
              [req.user.id, usage.name]
            );
            if (matchRows.length === 1) {
              libraryId = matchRows[0].library_id;
            } else if (matchRows.length > 1) {
              await connection.rollback();
              return res.status(409).json({
                code: 409,
                message: '试剂库不唯一，请选择具体试剂库',
                data: { type: 'ambiguous', name: usage.name }
              });
            }
          }

          if (!libraryId) {
            await connection.rollback();
            return res.status(400).json({ code: 400, message: '试剂库不能为空' });
          }

          if (amount === null || amount <= 0) {
            await connection.rollback();
            return res.status(400).json({ code: 400, message: '试剂用量不能为空' });
          }

          let reagentRow = null;
          if (source === 'text' && !usage.reagentId) {
            if (!usage.name) {
              await connection.rollback();
              return res.status(400).json({ code: 400, message: '试剂名称不能为空' });
            }
            console.log('Lookup reagent by name:', { name: usage.name, libraryId });
            const [rows] = await connection.query(
              'SELECT * FROM reagents WHERE library_id = ? AND name = ? FOR UPDATE',
              [libraryId, usage.name]
            );
            console.log('Lookup result:', {
              found: rows.length,
              reagents: rows.map(r => ({
                id: r.id,
                name: `"${r.name}"`,
                stock: r.stock_amount,
                libraryId: r.library_id
              }))
            });
            if (!rows.length) {
              console.log('试剂未入库:', { name: usage.name, libraryId });
              missing.push({
                name: usage.name,
                libraryId,
                unit: unit || '',
                stepIndex: usage.stepIndex, // ✅ 使用usage对象的stepIndex
                stepName: usage.stepName
              });
              continue;
            }
            reagentRow = rows[0];
          } else {
            if (!usage.reagentId) {
              await connection.rollback();
              return res.status(400).json({ code: 400, message: '试剂ID不能为空' });
            }
            const [rows] = await connection.query(
              'SELECT * FROM reagents WHERE id = ? AND library_id = ? FOR UPDATE',
              [usage.reagentId, libraryId]
            );
            if (!rows.length) {
              console.log('试剂未入库(按ID):', { reagentId: usage.reagentId, libraryId });
              missing.push({
                reagentId: usage.reagentId,
                libraryId,
                unit: unit || '',
                stepIndex: usage.stepIndex, // ✅ 使用usage对象的stepIndex
                stepName: usage.stepName
              });
              continue;
            }
            reagentRow = rows[0];
          }

          const currentStock = Number(reagentRow.stock_amount || 0);
          console.log('Preparing to deduct stock:', {
            reagentId: reagentRow.id,
            name: reagentRow.name,
            currentStock,
            deductAmount: amount,
            afterStock: currentStock - amount
          });
          if (currentStock < amount) {
            console.log('试剂库存不足:', { reagentId: reagentRow.id, currentStock, amount });
            outOfStock.push({
              reagentId: reagentRow.id,
              name: reagentRow.name,
              libraryId,
              stockAmount: currentStock,
              requiredAmount: amount,
              stepIndex: usage.stepIndex, // ✅ 使用usage对象的stepIndex
              stepName: usage.stepName
            });
            continue;
          }

          usageRecords.push({
            reagentId: reagentRow.id,
            libraryId,
            name: reagentRow.name,
            amount,
            unit: unit || reagentRow.unit || '',
            beforeStock: currentStock,
            afterStock: currentStock - amount,
            stepIndex: usage.stepIndex, // ✅ 使用usage对象的stepIndex
            stepName: usage.stepName,
            source,
            note: usage.note || ''
          });
        }

        if (missing.length > 0) {
          await connection.rollback();
          return res.status(409).json({
            code: 409,
            message: '试剂未入库',
            data: { type: 'missing', items: missing }
          });
        }

        if (outOfStock.length > 0) {
          await connection.rollback();
          return res.status(409).json({
            code: 409,
            message: '试剂库存不足',
            data: { type: 'out_of_stock', items: outOfStock }
          });
        }

        for (const usage of usageRecords) {
          console.log('扣减库存:', { reagentId: usage.reagentId, before: usage.beforeStock, after: usage.afterStock });
          await connection.query(
            'UPDATE reagents SET stock_amount = ? WHERE id = ?',
            [usage.afterStock, usage.reagentId]
          );
          console.log('Stock deducted:', { reagentId: usage.reagentId, newStock: usage.afterStock });

          const actionId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          await connection.query(
            `INSERT INTO reagent_actions
             (id, library_id, reagent_id, action, amount, unit, before_stock, after_stock,
              experiment_id, reminder_id, step_index, step_name, user_id, note, source)
             VALUES (?, ?, ?, 'use', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              actionId,
              usage.libraryId,
              usage.reagentId,
              usage.amount,
              usage.unit,
              usage.beforeStock,
              usage.afterStock,
              req.params.id,
              req.params.reminderId,
              usage.stepIndex || null, // ✅ 使用已定义的stepIndex
              usage.stepName || null,
              req.user.id,
              usage.note || '',
              usage.source || 'picker'
            ]
          );
        }
      }
    }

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