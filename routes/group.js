const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');

const router = express.Router();

// 生成邀请码
function generateInviteCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

// 获取我的团队列表
router.get('/', authMiddleware, async (req, res) => {
  try {
    console.log('📋 查询用户团队列表, 用户ID:', req.user.id);

    const [groups] = await pool.query(
      `SELECT g.*, gm.role,
              (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) as member_count
       FROM groups_table g
       JOIN group_members gm ON g.id = gm.group_id
       WHERE gm.user_id = ?
       ORDER BY gm.joined_at DESC`,
      [req.user.id]
    );

    console.log('📋 找到团队数:', groups.length);

    res.json({
      code: 0,
      data: groups.map(g => ({
        id: g.id,
        name: g.name,
        description: g.description,
        inviteCode: g.invite_code,
        role: g.role,
        memberCount: parseInt(g.member_count),
        createdAt: g.created_at
      }))
    });
  } catch (error) {
    console.error('获取团队列表失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取团队列表失败'
    });
  }
});

// 获取团队详情
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    console.log('📋 查询团队详情, ID:', req.params.id);

    const [groups] = await pool.query(
      'SELECT * FROM groups_table WHERE id = ?',
      [req.params.id]
    );

    console.log('📋 查询结果:', groups.length > 0 ? '找到团队' : '未找到团队');

    if (groups.length === 0) {
      return res.status(404).json({
        code: 404,
        message: '团队不存在'
      });
    }

    const group = groups[0];

    // 获取成员列表
    const [members] = await pool.query(
      `SELECT gm.*, u.nickname, u.avatar
       FROM group_members gm
       JOIN users u ON gm.user_id = u.id
       WHERE gm.group_id = ?
       ORDER BY gm.role DESC, gm.joined_at`,
      [req.params.id]
    );

    console.log('📋 团队成员数:', members.length);

    // 获取当前用户角色
    const currentMember = members.find(m => m.user_id === req.user.id);

    if (!currentMember) {
      return res.status(403).json({
        code: 403,
        message: '您不是该团队成员'
      });
    }

    // 获取共享的实验
    const [experiments] = await pool.query(
      `SELECT e.* FROM experiments e
       WHERE e.group_id = ? AND e.is_shared = 1
       ORDER BY e.created_at DESC`,
      [req.params.id]
    );

    // 计算当前天数
    const today = new Date();
    const experimentsWithDay = experiments.map(e => {
      const startDate = new Date(e.start_date);
      const diffTime = today - startDate;
      const currentDay = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
      return {
        id: e.id,
        name: e.name,
        type: e.type,
        status: e.status,
        currentDay
      };
    });

    res.json({
      code: 0,
      data: {
        id: group.id,
        name: group.name,
        description: group.description,
        inviteCode: group.invite_code,
        createdAt: group.created_at ? group.created_at.toISOString().split('T')[0] : '',
        isAdmin: currentMember.role === 'admin',
        members: members.map(m => ({
          userId: m.user_id,
          nickname: m.nickname,
          avatar: m.avatar,
          role: m.role,
          joinedAt: m.joined_at
        })),
        sharedExperiments: experimentsWithDay
      }
    });
  } catch (error) {
    console.error('获取团队详情失败:', error);
    res.status(500).json({
      code: 500,
      message: '获取团队详情失败'
    });
  }
});

// 创建团队
router.post('/', authMiddleware, async (req, res) => {
  const { name, description } = req.body;

  if (!name) {
    return res.status(400).json({
      code: 400,
      message: '团队名称不能为空'
    });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const groupId = 'group_' + Date.now();
    const inviteCode = generateInviteCode();

    // 创建团队
    await connection.query(
      `INSERT INTO groups_table (id, name, description, invite_code, created_by)
       VALUES (?, ?, ?, ?, ?)`,
      [groupId, name, description || '', inviteCode, req.user.id]
    );

    // 添加创建者为管理员
    await connection.query(
      `INSERT INTO group_members (group_id, user_id, role)
       VALUES (?, ?, 'admin')`,
      [groupId, req.user.id]
    );

    await connection.commit();

    res.json({
      code: 0,
      message: '创建成功',
      data: {
        id: groupId,
        inviteCode
      }
    });
  } catch (error) {
    await connection.rollback();
    console.error('创建团队失败:', error);
    res.status(500).json({
      code: 500,
      message: '创建团队失败'
    });
  } finally {
    connection.release();
  }
});

// 加入团队
router.post('/join', authMiddleware, async (req, res) => {
  const { inviteCode } = req.body;

  if (!inviteCode) {
    return res.status(400).json({
      code: 400,
      message: '请输入邀请码'
    });
  }

  try {
    // 查找团队
    const [groups] = await pool.query(
      'SELECT * FROM groups_table WHERE invite_code = ?',
      [inviteCode.toUpperCase()]
    );

    if (groups.length === 0) {
      return res.status(404).json({
        code: 404,
        message: '邀请码无效'
      });
    }

    const group = groups[0];

    // 检查是否已是成员
    const [existingMember] = await pool.query(
      'SELECT * FROM group_members WHERE group_id = ? AND user_id = ?',
      [group.id, req.user.id]
    );

    if (existingMember.length > 0) {
      return res.status(400).json({
        code: 400,
        message: '您已是该团队成员'
      });
    }

    // 加入团队
    await pool.query(
      `INSERT INTO group_members (group_id, user_id, role)
       VALUES (?, ?, 'member')`,
      [group.id, req.user.id]
    );

    res.json({
      code: 0,
      message: '加入成功',
      data: {
        id: group.id,
        name: group.name
      }
    });
  } catch (error) {
    console.error('加入团队失败:', error);
    res.status(500).json({
      code: 500,
      message: '加入团队失败'
    });
  }
});

// 移除成员
router.delete('/:id/members/:userId', authMiddleware, async (req, res) => {
  try {
    // 检查是否是管理员
    const [adminCheck] = await pool.query(
      'SELECT * FROM group_members WHERE group_id = ? AND user_id = ? AND role = "admin"',
      [req.params.id, req.user.id]
    );

    if (adminCheck.length === 0) {
      return res.status(403).json({
        code: 403,
        message: '只有管理员可以移除成员'
      });
    }

    // 不能移除自己
    if (req.params.userId === req.user.id) {
      return res.status(400).json({
        code: 400,
        message: '不能移除自己'
      });
    }

    await pool.query(
      'DELETE FROM group_members WHERE group_id = ? AND user_id = ?',
      [req.params.id, req.params.userId]
    );

    res.json({
      code: 0,
      message: '已移除'
    });
  } catch (error) {
    console.error('移除成员失败:', error);
    res.status(500).json({
      code: 500,
      message: '移除成员失败'
    });
  }
});

// 退出团队
router.post('/:id/leave', authMiddleware, async (req, res) => {
  try {
    // 检查是否是唯一管理员
    const [admins] = await pool.query(
      'SELECT * FROM group_members WHERE group_id = ? AND role = "admin"',
      [req.params.id]
    );

    if (admins.length === 1 && admins[0].user_id === req.user.id) {
      // 是唯一管理员，检查是否还有其他成员
      const [members] = await pool.query(
        'SELECT * FROM group_members WHERE group_id = ?',
        [req.params.id]
      );

      if (members.length > 1) {
        return res.status(400).json({
          code: 400,
          message: '请先转让管理员权限或移除其他成员'
        });
      }
    }

    // 退出团队
    await pool.query(
      'DELETE FROM group_members WHERE group_id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    // 检查团队是否还有成员
    const [remainingMembers] = await pool.query(
      'SELECT * FROM group_members WHERE group_id = ?',
      [req.params.id]
    );

    if (remainingMembers.length === 0) {
      // 没有成员了，删除团队
      await pool.query('DELETE FROM groups_table WHERE id = ?', [req.params.id]);
    }

    res.json({
      code: 0,
      message: '已退出团队'
    });
  } catch (error) {
    console.error('退出团队失败:', error);
    res.status(500).json({
      code: 500,
      message: '退出团队失败'
    });
  }
});

// 解散团队
router.delete('/:id', authMiddleware, async (req, res) => {
  const connection = await pool.getConnection();

  try {
    // 检查是否是管理员
    const [adminCheck] = await connection.query(
      'SELECT * FROM group_members WHERE group_id = ? AND user_id = ? AND role = "admin"',
      [req.params.id, req.user.id]
    );

    if (adminCheck.length === 0) {
      return res.status(403).json({
        code: 403,
        message: '只有管理员可以解散团队'
      });
    }

    await connection.beginTransaction();

    // 清除实验的团队关联
    await connection.query(
      'UPDATE experiments SET group_id = NULL, is_shared = 0 WHERE group_id = ?',
      [req.params.id]
    );

    // 清除菌种的团队关联
    await connection.query(
      'UPDATE strains SET group_id = NULL, is_shared = 0 WHERE group_id = ?',
      [req.params.id]
    );

    // 删除成员
    await connection.query('DELETE FROM group_members WHERE group_id = ?', [req.params.id]);

    // 删除团队
    await connection.query('DELETE FROM groups_table WHERE id = ?', [req.params.id]);

    await connection.commit();

    res.json({
      code: 0,
      message: '团队已解散'
    });
  } catch (error) {
    await connection.rollback();
    console.error('解散团队失败:', error);
    res.status(500).json({
      code: 500,
      message: '解散团队失败'
    });
  } finally {
    connection.release();
  }
});

module.exports = router;
