const express = require('express');
const cors = require('cors');
const reagentRoutes = require('./routes/reagent');
const uploadRoutes = require('./routes/upload');
const path = require('path');
const bodyParser = require('body-parser');
require('dotenv').config();

const { initDatabase } = require('./config/database');
const scheduler = require('./utils/scheduler');

// 路由
const authRoutes = require('./routes/auth');
const strainRoutes = require('./routes/strain');
const experimentRoutes = require('./routes/experiment');
const templateRoutes = require('./routes/template');
const groupRoutes = require('./routes/group');

const app = express();
const PORT = process.env.PORT || 3000;

// Disable ETag to avoid 304 for dynamic APIs
app.set('etag', false);

// 中间件
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));
app.use('/public', express.static(path.join(__dirname, 'public')));
app.use('/api/upload', uploadRoutes);

// 请求日志
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

// 路由注册
app.use('/api/auth', authRoutes);
app.use('/api/strains', strainRoutes);
app.use('/api/experiments', experimentRoutes);
app.use('/api/templates', templateRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/reagents', reagentRoutes);
app.use('/api/reagent-libraries', require('./routes/reagentLibrary'));

// 健康检查
app.get('/api/health', (req, res) => {
  res.json({
    code: 0,
    message: 'Server is running',
    time: new Date().toISOString()
  });
});

// 错误处理
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).json({
    code: 500,
    message: '服务器内部错误'
  });
});

// 404处理
app.use((req, res) => {
  res.status(404).json({
    code: 404,
    message: '接口不存在'
  });
});

// 启动服务器
async function startServer() {
  try {
    // 初始化数据库
    await initDatabase();
    
    // 启动定时任务
    scheduler.start();

    // 启动服务器
    app.listen(PORT, () => {
      console.log(`
========================================
  🚀 实验提醒助手服务器已启动
  📍 地址: http://localhost:${PORT}
  📅 时间: ${new Date().toLocaleString()}
========================================
      `);
    });
  } catch (error) {
    console.error('服务器启动失败:', error);
    process.exit(1);
  }
}

startServer();

