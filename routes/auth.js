const express = require('express');
const jwt = require('jsonwebtoken');
const { pool } = require('../config/database');
const wechatService = require('../services/wechat');
const authMiddleware = require('../middleware/auth');
require('dotenv').config();

// 开发模式开关（开发时设为 true，上线前改为 false）
const DEV_MODE = false;

const router = express.Router();

// 微信登录
router.post('/login', async (req, res) => {
  const { code, nickname, avatar } = req.body;
    // 开发模式：跳过微信验证
  if (DEV_MODE) {
    console.log('🔧 开发模式：跳过微信验证');
    
    const connection = await pool.getConnection();
    try {
      // 使用固定的测试 openid（同一个用户）
      const testOpenid = 'dev_test_user_fixed';  // 改成固定值
      
      const [users] = await connection.query(
        'SELECT * FROM users WHERE openid = ?',
        [testOpenid]
      );

      let user;

      if (users.length === 0) {
        // 第一次登录，创建用户
        const userId = 'user_dev_001';  // 固定的用户ID
        await connection.query(
          'INSERT INTO users (id, openid, nickname, avatar) VALUES (?, ?, ?, ?)',
          [userId, testOpenid, nickname || '测试用户', avatar || '']
        );
        user = {
          id: userId,
          openid: testOpenid,
          nickname: nickname || '测试用户',
          avatar: avatar || '',
          default_remind_time: '09:00',
          remind_interval: 60,
          max_repeat: 3
        };
        console.log('✅ 创建新测试用户:', userId);
      } else {
        // 已存在，使用已有用户
        user = users[0];
        console.log('✅ 使用已有测试用户:', user.id);
        
        // 更新昵称和头像
        if (nickname || avatar) {
          await connection.query(
            'UPDATE users SET nickname = ?, avatar = ? WHERE id = ?',
            [nickname || user.nickname, avatar || user.avatar, user.id]
          );
          user.nickname = nickname || user.nickname;
          user.avatar = avatar || user.avatar;
        }
      }

      const token = jwt.sign(
        { id: user.id, openid: user.openid },
        process.env.JWT_SECRET,
        { expiresIn: '30d' }
      );

      return res.json({
        code: 0,
        message: '登录成功（开发模式）',
        data: {
          token,
          userInfo: {
            id: user.id,
            nickname: user.nickname,
            avatar: user.avatar,
            defaultRemindTime: user.default_remind_time,
            remindInterval: user.remind_interval,
            maxRepeat: user.max_repeat
          }
        }
      });
    } catch (error) {
      console.error('开发模式登录失败:', error);
      return res.status(500).json({
        code: 500,
        message: '登录失败'
      });
    } finally {
      connection.release();
    }
  }

  if (!code) {
    return res.status(400).json({
      code: 400,
      message: '缺少code参数'
    });
  }

  try {
    // 通过code获取openid
    const sessionData = await wechatService.code2Session(code);
    const { openid } = sessionData;

    const connection = await pool.getConnection();

    try {
      // 查询用户是否存在
      const [users] = await connection.query(
        'SELECT * FROM users WHERE openid = ?',
        [openid]
      );

      let user;
      const userId = 'user_' + Date.now();

      if (users.length === 0) {
        // 新用户，创建记录
        await connection.query(
          'INSERT INTO users (id, openid, nickname, avatar) VALUES (?, ?, ?, ?)',
          [userId, openid, nickname || '微信用户', avatar || '']
        );
        user = {
          id: userId,
          openid,
          nickname: nickname || '微信用户',
          avatar: avatar || '',
          default_remind_time: '09:00',
          remind_interval: 60,
          max_repeat: 3
        };
      } else {
        user = users[0];
        // 更新用户信息
        if (nickname || avatar) {
          await connection.query(
            'UPDATE users SET nickname = ?, avatar = ? WHERE id = ?',
            [nickname || user.nickname, avatar || user.avatar, user.id]
          );
          user.nickname = nickname || user.nickname;
          user.avatar = avatar || user.avatar;
        }
      }

      // 生成token
      const token = jwt.sign(
        { id: user.id, openid: user.openid },
        process.env.JWT_SECRET,
        { expiresIn: '30d' }
      );

      res.json({
        code: 0,
        message: '登录成功',
        data: {
          token,
          userInfo: {
            id: user.id,
            nickname: user.nickname,
            avatar: user.avatar,
            defaultRemindTime: user.default_remind_time,
            remindInterval: user.remind_interval,
            maxRepeat: user.max_repeat
          }
        }
      });
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error('登录失败:', error);
    res.status(500).json({
      code: 500,
      message: '登录失败'
    });
  }
});

// 获取用户信息
router.get('/userinfo', authMiddleware, async (req, res) => {
  try {
    const [users] = await pool.query(
      'SELECT * FROM users WHERE id = ?',
      [req.user.id]
    );

    if (users.length === 0) {
      return res.status(404).json({
        code: 404,
        message: '用户不存在'
      });
    }

    const user = users[0];
    res.json({
      code: 0,
      data: {
        id: user.id,
        nickname: user.nickname,
        avatar: user.avatar,
        phone: user.phone,
        defaultRemindTime: user.default_remind_time,
        remindInterval: user.remind_interval,
        maxRepeat: user.max_repeat
      }
    });
  } catch (error) {
    console.error('获取用户信息失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取用户信息失败'
    });
  }
});
// 更新个人资料（昵称 / 头像）
router.put('/profile', authMiddleware, async (req, res) => {
  const { nickname, avatar } = req.body;
  const userId = req.user.id;

  try {
    // 动态构建 SQL，只更新传了的字段
    let updates = [];
    let params = [];

    if (nickname !== undefined) {
      updates.push('nickname = ?');
      params.push(nickname);
    }

    if (avatar !== undefined) {
      updates.push('avatar = ?');
      params.push(avatar);
    }

    if (updates.length === 0) {
      return res.json({ code: 0, message: '无须更新' });
    }

    params.push(userId); // WHERE id = ? 的参数

    await pool.query(
      `UPDATE users SET ${updates.join(', ')} WHERE id = ?`,
      params
    );

    res.json({ code: 0, message: '资料已更新' });
  } catch (error) {
    console.error('更新个人资料失败:', error);
    res.status(500).json({ code: 500, message: '更新失败' });
  }
});
// 更新用户设置
router.put('/settings', authMiddleware, async (req, res) => {
  const { defaultRemindTime, remindInterval, maxRepeat } = req.body;

  try {
    await pool.query(
      'UPDATE users SET default_remind_time = ?, remind_interval = ?, max_repeat = ? WHERE id = ?',
      [defaultRemindTime || '09:00', remindInterval || 60, maxRepeat || 3, req.user.id]
    );

    res.json({
      code: 0,
      message: '设置已更新'
    });
  } catch (error) {
    console.error('更新设置失败:', error);
    res.status(500).json({
      code: 500,
      message: '更新设置失败'
    });
  }
});

module.exports = router;
