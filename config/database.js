const mysql = require('mysql2/promise');
require('dotenv').config();

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// 初始化数据库表
async function initDatabase() {
  const connection = await pool.getConnection();
  
  try {
    // 创建数据库（如果不存在）
    await connection.query(`CREATE DATABASE IF NOT EXISTS ${process.env.DB_NAME} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await connection.query(`USE ${process.env.DB_NAME}`);

    // 用户表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(50) PRIMARY KEY,
        openid VARCHAR(100) UNIQUE NOT NULL,
        nickname VARCHAR(100),
        avatar VARCHAR(500),
        phone VARCHAR(20),
        default_remind_time VARCHAR(10) DEFAULT '09:00',
        remind_interval INT DEFAULT 60,
        max_repeat INT DEFAULT 3,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    // 团队表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS groups_table (
        id VARCHAR(50) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        description TEXT,
        invite_code VARCHAR(10) UNIQUE,
        created_by VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    // 团队成员表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS group_members (
        id INT AUTO_INCREMENT PRIMARY KEY,
        group_id VARCHAR(50) NOT NULL,
        user_id VARCHAR(50) NOT NULL,
        role ENUM('admin', 'member') DEFAULT 'member',
        joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_member (group_id, user_id)
      )
    `);

    // 菌种表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS strains (
        id VARCHAR(50) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        description TEXT,
        source VARCHAR(200),
        storage_location VARCHAR(200),
        conditions JSON,
        is_shared BOOLEAN DEFAULT FALSE,
        group_id VARCHAR(50),
        created_by VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    // 实验表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS experiments (
        id VARCHAR(50) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        type VARCHAR(50),
        description TEXT,
        template_id VARCHAR(50),
        status ENUM('ongoing', 'completed', 'terminated') DEFAULT 'ongoing',
        start_date DATE NOT NULL,
        is_shared BOOLEAN DEFAULT FALSE,
        group_id VARCHAR(50),
        created_by VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    // 实验-菌种关联表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS experiment_strains (
        id INT AUTO_INCREMENT PRIMARY KEY,
        experiment_id VARCHAR(50) NOT NULL,
        strain_id VARCHAR(50) NOT NULL,
        UNIQUE KEY unique_exp_strain (experiment_id, strain_id)
      )
    `);

    // 提醒计划表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS reminders (
        id VARCHAR(50) PRIMARY KEY,
        experiment_id VARCHAR(50) NOT NULL,
        day_type ENUM('day', 'hour') DEFAULT 'day',
        day_num INT NOT NULL,
        remind_time VARCHAR(10),
        content TEXT,
        need_photo BOOLEAN DEFAULT FALSE,
        status ENUM('pending', 'done', 'skipped') DEFAULT 'pending',
        reagent_usages JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 旧表补充字段
    try {
      await connection.query('ALTER TABLE reminders ADD COLUMN reagent_usages JSON');
    } catch (err) {
      // 字段已存在等报错忽略
    }

    // 操作日志表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS operation_logs (
        id VARCHAR(50) PRIMARY KEY,
        experiment_id VARCHAR(50),
        strain_id VARCHAR(50),
        reminder_id VARCHAR(50),
        content TEXT,
        images JSON,
        operated_by VARCHAR(50),
        operated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 模板表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS templates (
        id VARCHAR(50) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        type VARCHAR(50),
        steps JSON,
        total_days INT DEFAULT 0,
        is_system BOOLEAN DEFAULT FALSE,
        created_by VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 试剂库表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS reagent_libraries (
        id VARCHAR(50) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        description TEXT,
        invite_code VARCHAR(10) UNIQUE,
        created_by VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    // 试剂库成员表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS reagent_library_members (
        id INT AUTO_INCREMENT PRIMARY KEY,
        library_id VARCHAR(50) NOT NULL,
        user_id VARCHAR(50) NOT NULL,
        role ENUM('admin', 'member') DEFAULT 'member',
        joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_lib_member (library_id, user_id)
      )
    `);

    // 试剂表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS reagents (
        id VARCHAR(50) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        description TEXT,
        unit VARCHAR(20),
        stock_amount DECIMAL(10,2),
        is_deleted TINYINT(1) DEFAULT 0,
        deleted_at TIMESTAMP NULL,
        library_id VARCHAR(50) NOT NULL,
        created_by VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    // 试剂使用/入库记录表
    await connection.query(`
      CREATE TABLE IF NOT EXISTS reagent_actions (
        id VARCHAR(50) PRIMARY KEY,
        library_id VARCHAR(50) NOT NULL,
        reagent_id VARCHAR(50),
        action ENUM('use', 'restock', 'adjust', 'create') NOT NULL,
        amount DECIMAL(10,2),
        unit VARCHAR(20),
        before_stock DECIMAL(10,2),
        after_stock DECIMAL(10,2),
        experiment_id VARCHAR(50),
        reminder_id VARCHAR(50),
        step_index INT,
        step_name VARCHAR(200),
        user_id VARCHAR(50),
        note TEXT,
        source VARCHAR(20),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_reagent_actions_library (library_id),
        INDEX idx_reagent_actions_reagent (reagent_id),
        INDEX idx_reagent_actions_experiment (experiment_id),
        INDEX idx_reagent_actions_reminder (reminder_id),
        INDEX idx_reagent_actions_action (action),
        INDEX idx_reagent_actions_created_at (created_at)
      )
    `);

    try {
      await connection.query('ALTER TABLE reagent_actions ADD COLUMN reminder_id VARCHAR(50)');
      await connection.query('CREATE INDEX idx_reagent_actions_reminder ON reagent_actions (reminder_id)');
    } catch (err) {
      // 字段已存在等报错忽略
    }

    // 补充更新试剂表：如果存在老的 is_shared 和 group_id 字段，则将其删除
    try {
      await connection.query('ALTER TABLE reagents DROP COLUMN is_shared, DROP COLUMN group_id');
      console.log('✅ 已清理试剂表无用的 is_shared 和 group_id 字段');
    } catch (err) {
      // 字段不存在等报错忽略
    }
    // 确保旧表也有 library_id
    try {
      await connection.query('ALTER TABLE reagents ADD COLUMN library_id VARCHAR(50)');
    } catch (err) {}
    // 软删除字段
    try {
      await connection.query('ALTER TABLE reagents ADD COLUMN is_deleted TINYINT(1) DEFAULT 0');
    } catch (err) {}
    try {
      await connection.query('ALTER TABLE reagents ADD COLUMN deleted_at TIMESTAMP NULL');
    } catch (err) {}
    // 提醒任务队列表（用于定时发送）
    await connection.query(`
      CREATE TABLE IF NOT EXISTS reminder_queue (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id VARCHAR(50) NOT NULL,
        experiment_id VARCHAR(50) NOT NULL,
        reminder_id VARCHAR(50) NOT NULL,
        scheduled_time DATETIME NOT NULL,
        title VARCHAR(200),
        content TEXT,
        status ENUM('pending', 'sent', 'failed') DEFAULT 'pending',
        retry_count INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_scheduled_time (scheduled_time),
        INDEX idx_status (status)
      )
    `);

    console.log('✅ 数据库表初始化成功');
  } catch (error) {
    console.error('❌ 数据库初始化失败:', error);
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = { pool, initDatabase };
