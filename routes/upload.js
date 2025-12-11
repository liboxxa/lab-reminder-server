const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const authMiddleware = require('../middleware/auth');

const router = express.Router();

// 配置存储
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const dir = 'public/uploads/avatars';
    if (!fs.existsSync(dir)){
        fs.mkdirSync(dir, { recursive: true });
    }
    cb(null, dir);
  },
  filename: function (req, file, cb) {
    // 文件名：user_用户ID_时间戳.ext
    const ext = path.extname(file.originalname);
    cb(null, `user_${req.user.id}_${Date.now()}${ext}`);
  }
});

const upload = multer({ 
  storage: storage,
  limits: { fileSize: 2 * 1024 * 1024 } // 限制 2MB
});

// 上传头像接口
router.post('/avatar', authMiddleware, upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ code: 400, message: '请选择文件' });
  }

  // 拼接完整 URL（根据你的实际域名配置）
  // 也可以让前端只存相对路径，这里为了方便直接存绝对路径
  // 注意：req.protocol + '://' + req.get('host') 在反向代理下可能不准，
  // 建议直接用你的域名常量，或者让前端拼
  const fileUrl = `https://aixlab.online/public/uploads/avatars/${req.file.filename}`;

  res.json({
    code: 0,
    data: { url: fileUrl }
  });
});

module.exports = router;