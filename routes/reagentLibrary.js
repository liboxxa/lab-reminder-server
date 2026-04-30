const express = require('express');
const { pool } = require('../config/database');
const authMiddleware = require('../middleware/auth');

const router = express.Router();

/** 生成6位随机邀请码 */
function generateInviteCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

/** 获取我加入的全部试剂库列表 */
router.get('/', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const [libraries] = await pool.query(`
      SELECT rl.*, rlm.role, u.nickname as creator_name
      FROM reagent_libraries rl
      JOIN reagent_library_members rlm ON rl.id = rlm.library_id
      LEFT JOIN users u ON rl.created_by = u.id
      WHERE rlm.user_id = ?
      ORDER BY rlm.joined_at DESC
    `, [userId]);

    res.json({
      code: 0,
      data: libraries.map(l => ({
        id: l.id,
        name: l.name,
        description: l.description,
        inviteCode: l.invite_code,
        role: l.role,
        createdBy: l.created_by,
        creatorName: l.creator_name,
        createdAt: l.created_at
      }))
    });
  } catch (error) {
    console.error('获取试剂库列表失败:', error);
    res.status(500).json({ code: 500, message: '获取试剂库列表失败' });
  }
});

/** 创建试剂库 */
router.post('/', authMiddleware, async (req, res) => {
  const { name, description } = req.body;
  if (!name) return res.status(400).json({ code: 400, message: '试剂库名称不能为空' });

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const libraryId = 'lib_' + Date.now();
    let inviteCode = generateInviteCode();
    // 简单查重
    let [exists] = await connection.query('SELECT id FROM reagent_libraries WHERE invite_code = ?', [inviteCode]);
    while (exists.length > 0) {
      inviteCode = generateInviteCode();
      [exists] = await connection.query('SELECT id FROM reagent_libraries WHERE invite_code = ?', [inviteCode]);
    }

    await connection.query(
      `INSERT INTO reagent_libraries (id, name, description, invite_code, created_by) VALUES (?, ?, ?, ?, ?)`,
      [libraryId, name, description || '', inviteCode, req.user.id]
    );

    // 把自己加为管理员
    await connection.query(
      `INSERT INTO reagent_library_members (library_id, user_id, role) VALUES (?, ?, 'admin')`,
      [libraryId, req.user.id]
    );

    await connection.commit();
    res.json({ code: 0, message: '试剂库创建成功', data: { id: libraryId, inviteCode } });
  } catch (error) {
    await connection.rollback();
    console.error('创建试剂库失败:', error);
    res.status(500).json({ code: 500, message: '创建试剂库失败' });
  } finally {
    connection.release();
  }
});

/** 通过邀请码加入试剂库 */
router.post('/join', authMiddleware, async (req, res) => {
  const { inviteCode } = req.body;
  if (!inviteCode) return res.status(400).json({ code: 400, message: '邀请码不能为空' });

  try {
    const [libraries] = await pool.query('SELECT id, name FROM reagent_libraries WHERE invite_code = ?', [inviteCode]);
    if (!libraries.length) return res.status(404).json({ code: 404, message: '邀请码无效' });

    const libraryId = libraries[0].id;
    const libraryName = libraries[0].name;

    // 检查是否已加入
    const [members] = await pool.query(
      'SELECT id FROM reagent_library_members WHERE library_id = ? AND user_id = ?',
      [libraryId, req.user.id]
    );

    if (members.length) {
      return res.status(400).json({ code: 400, message: '您已经加入了该试剂库' });
    }

    await pool.query(
      `INSERT INTO reagent_library_members (library_id, user_id, role) VALUES (?, ?, 'member')`,
      [libraryId, req.user.id]
    );

    res.json({ code: 0, message: '成功加入试剂库', data: { id: libraryId, name: libraryName } });
  } catch (error) {
    console.error('加入试剂库失败:', error);
    res.status(500).json({ code: 500, message: '加入试剂库失败' });
  }
});

/** 获取试剂库的成员列表 */
router.get('/:id/members', authMiddleware, async (req, res) => {
  try {
    const libraryId = req.params.id;
    // 检查是否有权限
    const [myMembership] = await pool.query(
      'SELECT id FROM reagent_library_members WHERE library_id = ? AND user_id = ?',
      [libraryId, req.user.id]
    );
    if (!myMembership.length) return res.status(403).json({ code: 403, message: '无权访问' });

    const [members] = await pool.query(`
      SELECT m.role, m.joined_at, u.id, u.nickname, u.avatar
      FROM reagent_library_members m
      JOIN users u ON m.user_id = u.id
      WHERE m.library_id = ?
      ORDER BY m.joined_at ASC
    `, [libraryId]);

    res.json({
      code: 0,
      data: members.map(m => ({
        userId: m.id,
        nickname: m.nickname,
        avatar: m.avatar,
        role: m.role,
        joinedAt: m.joined_at
      }))
    });
  } catch (error) {
    console.error('获取试剂库成员失败:', error);
    res.status(500).json({ code: 500, message: '获取成员失败' });
  }
});

module.exports = router;