const schedule = require('node-schedule');
const { pool } = require('../config/database');
const wechatService = require('../services/wechat');
require('dotenv').config();

class Scheduler {
  constructor() {
    this.job = null;
  }

  // 启动定时任务：每分钟检查一次队列
  start() {
    this.job = schedule.scheduleJob('* * * * *', async () => {
      await this.processReminderQueue();
    });
    console.log('✅ 定时任务已启动');
  }

  // 处理提醒队列
  async processReminderQueue() {
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query(`
        SELECT rq.*, u.openid, e.name AS experiment_name
        FROM reminder_queue rq
        JOIN users u ON rq.user_id = u.id
        JOIN experiments e ON rq.experiment_id = e.id
        WHERE rq.status = 'pending'
          AND rq.scheduled_time <= NOW()
          AND rq.retry_count < 3
        ORDER BY rq.scheduled_time ASC
        LIMIT 10
      `);

      if (!rows.length) {
        return;
      }

      console.log(`🔔 待发送提醒数量: ${rows.length}`);

      for (const r of rows) {
        try {
          const scheduled = r.scheduled_time; // DATETIME
          const experimentName = r.experiment_name || '';
          const content = r.content || '';

          // 生成标题（thing1），不要超过 20 个汉字
          const title =
            (experimentName.slice(0, 8) + ' ' + content.slice(0, 12)).trim() ||
            '实验待办提醒';

          // 按你的模板字段：
          // thing1: 待办事项
          // time2: 开始时间
          // time3: 截止时间
          // thing4: 重复类型
          const sendData = {
            thing1: { value: title },                                      // 待办事项标题
            time2:  { value: this.formatDateTime(scheduled) },            // 开始时间
            time3:  { value: this.formatDateTime(scheduled) },            // 截止时间（先用同一个时间）
            thing4: { value: '单次提醒' }                                  // 重复类型
          };

          console.log('📨 即将发送订阅消息:', {
            to: r.openid,
            scheduled: this.formatDateTime(scheduled),
            data: sendData
          });

          const ok = await wechatService.sendSubscribeMessage(
            r.openid,
            process.env.WX_TEMPLATE_ID,
            sendData,
            `/pages/experiment/detail/detail?id=${r.experiment_id}`
          );

          if (ok) {
            await connection.query(
              'UPDATE reminder_queue SET status = "sent" WHERE id = ?',
              [r.id]
            );
            console.log('✅ 订阅消息发送成功, queue id:', r.id);
          } else {
            await connection.query(
              'UPDATE reminder_queue SET retry_count = retry_count + 1 WHERE id = ?',
              [r.id]
            );
            console.log('❌ 订阅消息发送失败, queue id:', r.id);
          }
        } catch (err) {
          console.error('处理单条提醒出错:', err);
          await connection.query(
            'UPDATE reminder_queue SET retry_count = retry_count + 1 WHERE id = ?',
            [r.id]
          );
        }
      }
    } catch (err) {
      console.error('处理提醒队列失败:', err);
    } finally {
      connection.release();
    }
  }

  // 格式化日期时间为 "YYYY-MM-DD HH:mm"
  formatDateTime(date) {
    const d = date instanceof Date ? date : new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hour = String(d.getHours()).padStart(2, '0');
    const minute = String(d.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day} ${hour}:${minute}`;
  }

  // 停止定时任务
  stop() {
    if (this.job) {
      this.job.cancel();
      console.log('定时任务已停止');
    }
  }
}

module.exports = new Scheduler();

