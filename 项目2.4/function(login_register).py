from flask import Flask, request, jsonify, render_template, redirect, url_for, session
import mysql.connector
import re
import logging
from logging.handlers import RotatingFileHandler
import bcrypt
from flask_cors import CORS
from datetime import datetime, timedelta
import os
import random
from functools import wraps
import requests
from contextlib import contextmanager

app = Flask(__name__)
# 跨域配置：支持所有域名、允许携带Cookie（与前端匹配）
CORS(app, resources=r'/*', supports_credentials=True, origins='*')
app.secret_key = os.getenv("FLASK_SECRET_KEY", "200529")
app.config['PERMANENT_SESSION_LIFETIME'] = timedelta(minutes=30)

# 第三方API配置（可选，用于手机号归属地查询）
JUHE_APPKEY = "78aeb2f0c7de4d085a4e321a8e1a52c3"
JUHE_PHONE_API_URL = "http://apis.juhe.cn/mobile/get"

# 数据库配置（用户可根据实际环境修改）
DB_PASSWORD = os.getenv("DB_PASSWORD", "200529")
config = {
    "user": "root",
    "password": DB_PASSWORD,
    "host": "127.0.0.1",
    "port": 3306,
    "database": "new_db",
    "charset": "utf8mb4"
}

server_config = {
    "user": "root",
    "password": DB_PASSWORD,
    "host": "127.0.0.1",
    "port": 3306,
    "charset": "utf8mb4"
}

# 验证码缓存配置
verify_codes = {}  # {phone: (code, expire_time, send_count)}
MAX_SEND_COUNT = 5
SEND_INTERVAL = 60

# ===================== [新增] 核心配置：三层画像体系与映射 =====================

# 1. 标签体系 (Layer 1-3)
SYSTEM_TAGS_CONFIG = [
    # Layer 1: 基础属性 (无需用户选，系统自动分析)
    (1, '00后', '年龄'), (1, '90后', '年龄'), (1, '80后', '年龄'), (1, '银发族', '年龄'),
    (1, '上班族', '职业'), (1, '学生党', '职业'), (1, '自由职业', '职业'),
    # Layer 2: 兴趣/生活方式 (注册选填)
    (2, '极简风', '视觉偏好'), (2, '热烈风', '视觉偏好'), (2, '复古风', '视觉偏好'),
    (2, '健身达人', '兴趣'), (2, '二次元', '兴趣'), (2, '养生派', '兴趣'), (2, '夜猫子', '兴趣'),
    (2, '旅行控', '兴趣'), (2, '宅家党', '兴趣'), (2, '美妆时尚', '兴趣'), (2, '商务精英', '兴趣'),
    # Layer 3: 饮食偏好 (菜品关联)
    (3, '无辣不欢', '口味'), (3, '嗜甜如命', '口味'), (3, '清淡原味', '口味'), (3, '重油重盐', '口味'),
    (3, '肉食动物', '食材'), (3, '海鲜控', '食材'), (3, '碳水教主', '食材'), (3, '绿色素食', '食材'),
    (3, '高热量', '卡路里'), (3, '低脂轻食', '卡路里'), (3, '高蛋白', '卡路里'),
    (3, '一人食', '场景'), (3, '聚会大餐', '场景'), (3, '商务宴请', '场景'), (3, '精致下午茶', '场景'),
    (3, '酸爽开胃', '口味'), (3, '家庭便餐', '场景')
]

# 2. 菜品 -> 标签映射 (用于隐式打标)
DISH_TAG_MAP = {
    "水煮牛肉": ["无辣不欢", "肉食动物", "重油重盐", "聚会大餐", "热烈风"],
    "麻婆豆腐": ["无辣不欢", "重油重盐", "碳水教主", "家庭便餐"],
    "宫保鸡丁": ["酸爽开胃", "肉食动物", "重油重盐"],
    "回锅肉": ["肉食动物", "重油重盐", "高热量", "家庭便餐"],
    "法式牛排": ["肉食动物", "高蛋白", "商务宴请", "精致下午茶", "极简风"],
    "意大利面": ["碳水教主", "一人食", "西餐"],
    "田园沙拉": ["低脂轻食", "绿色素食", "养生派", "极简风"],
    "提拉米苏": ["嗜甜如命", "高热量", "精致下午茶", "美妆时尚"],
    "巧克力蛋糕": ["嗜甜如命", "高热量", "二次元"],
    "冬阴功汤": ["酸爽开胃", "海鲜控", "旅行控"],
    "白切鸡": ["肉食动物", "清淡原味", "高蛋白", "养生派"],
    "西红柿炒鸡蛋": ["清淡原味", "家庭便餐", "快速填饱"],
    "红烧肉": ["肉食动物", "高热量", "重油重盐", "家庭便餐"]
}

# 3. AI 反推规则 (隐式推断)
INFERENCE_RULES = {
    'body_management': {
        '高热量': ('体脂偏高风险', 5), '重油重盐': ('体脂偏高风险', 3), '嗜甜如命': ('糖分依赖', 4),
        '低脂轻食': ('身材管理族', 5), '健身达人': ('身材管理族', 3), '绿色素食': ('清瘦/养生体质', 4)
    },
    'social_status': {
        '儿童套餐': ('有娃家庭', 10), '家庭便餐': ('有娃家庭', 5),
        '一人食': ('单身独居', 5), '宅家党': ('单身独居', 3),
        '商务宴请': ('商务精英', 5), '精致下午茶': ('名媛/社交活跃', 4)
    },
    'hidden_interest': {
        '极简风': ('潜在轻食爱好者', 4), '热烈风': ('潜在川菜爱好者', 4),
        '二次元': ('潜在零食/快餐爱好者', 3), '旅行控': ('潜在异域风味探索者', 3)
    }
}

# ===================== 日志配置 =====================
def setup_logging():
    log_dir = os.path.join(os.path.dirname(__file__), 'logs')
    os.makedirs(log_dir, exist_ok=True)
    log_file = os.path.join(log_dir, 'flask_server.log')
    log_format = '%(asctime)s - %(levelname)s - %(module)s - %(message)s'
    date_format = '%Y-%m-%d %H:%M:%S'

    handler = RotatingFileHandler(
        log_file, maxBytes=5*1024*1024, backupCount=5, encoding='utf-8'
    )
    handler.setFormatter(logging.Formatter(log_format, datefmt=date_format))
    app.logger.setLevel(logging.INFO)
    handler.setLevel(logging.INFO)
    app.logger.addHandler(handler)
    app.logger.addHandler(logging.StreamHandler())

setup_logging()

# ===================== 数据库工具 =====================
@contextmanager
def db_connection(db_config):
    """数据库连接上下文管理器（自动提交/回滚、关闭连接）"""
    conn = None
    cursor = None
    try:
        conn = mysql.connector.connect(**db_config)
        cursor = conn.cursor(dictionary=True)
        yield conn, cursor
        conn.commit()
    except mysql.connector.Error as e:
        if conn:
            conn.rollback()
        app.logger.error(f"数据库操作失败: {str(e)}")
        raise
    finally:
        if cursor:
            cursor.close()
        if conn:
            conn.close()

def get_user_db_config():
    """获取当前用户的专属数据库配置"""
    if 'role' in session and session['role'] == 'admin':
        raise ValueError("管理员操作需显式指定数据库名")
    if 'db_name' not in session:
        raise PermissionError("请先登录")
    db_config = server_config.copy()
    db_config['database'] = session['db_name']
    return db_config

# ===================== 数据初始化与读取 =====================
def init_database():
    """初始化数据库（创建所有必要表，含相似标签状态表）"""
    try:
        with db_connection(config) as (conn, cursor):
            # 1. 用户表
            cursor.execute("""
                           CREATE TABLE IF NOT EXISTS user (
                                                               id INT AUTO_INCREMENT PRIMARY KEY,
                                                               user_name VARCHAR(50) NOT NULL UNIQUE COMMENT '用户名',
                                                               pass_word VARCHAR(255) NOT NULL COMMENT '加密密码',
                                                               db_name VARCHAR(100) NULL COMMENT '用户专属数据库名',
                                                               sex VARCHAR(10) DEFAULT '' COMMENT '性别',
                                                               age VARCHAR(20) NULL COMMENT '年龄段（如18-25）',
                                                               localplace VARCHAR(100) DEFAULT '' COMMENT '所在地',
                                                               phone VARCHAR(20) DEFAULT '' COMMENT '手机号',
                                                               phone_city VARCHAR(50) DEFAULT '' COMMENT '手机号归属城市',
                                                               occupation VARCHAR(100) DEFAULT '' COMMENT '职业',
                                                               role VARCHAR(20) NOT NULL DEFAULT 'normal' COMMENT '角色',
                                                               created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                           ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                           """)

            # 2. 手机号段表（用于归属地查询）
            cursor.execute("""
                           CREATE TABLE IF NOT EXISTS phone_segment (
                                                                        id INT AUTO_INCREMENT PRIMARY KEY,
                                                                        prefix CHAR(7) NOT NULL UNIQUE COMMENT '手机号前7位',
                                                                        province VARCHAR(50) NOT NULL COMMENT '省份',
                                                                        city VARCHAR(50) NOT NULL COMMENT '城市',
                                                                        operator VARCHAR(20) DEFAULT '' COMMENT '运营商',
                                                                        update_time DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                           ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                           """)

            # 3. 用户相似度表
            cursor.execute("""
                           CREATE TABLE IF NOT EXISTS user_similarity (
                                                                          id INT AUTO_INCREMENT PRIMARY KEY,
                                                                          source_user_id INT NOT NULL COMMENT '源用户ID',
                                                                          target_user_id INT NOT NULL COMMENT '目标用户ID',
                                                                          similarity FLOAT NOT NULL COMMENT '相似度（0-100）',
                                                                          match_fields TEXT COMMENT '匹配的属性字段',
                                                                          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                                                          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                                                                          UNIQUE KEY uk_user_pair (source_user_id, target_user_id),
                                                                          FOREIGN KEY (source_user_id) REFERENCES user(id) ON DELETE CASCADE,
                                                                          FOREIGN KEY (target_user_id) REFERENCES user(id) ON DELETE CASCADE,
                                                                          INDEX idx_source_user (source_user_id)
                           ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT '用户属性相似度关系表'
                           """)

            # 4. 相似用户推荐菜品表
            cursor.execute("""
                           CREATE TABLE IF NOT EXISTS user_recommended_dishes (
                                                                                  id INT AUTO_INCREMENT PRIMARY KEY,
                                                                                  user_id INT NOT NULL COMMENT '目标用户ID',
                                                                                  similar_user_id INT NOT NULL COMMENT '相似用户ID',
                                                                                  dish_name VARCHAR(255) NOT NULL COMMENT '推荐菜品名',
                                                                                  dish_click_count INT NOT NULL COMMENT '相似用户对该菜品的点击量',
                                                                                  similarity FLOAT NOT NULL COMMENT '用户对相似度',
                                                                                  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                                                                  UNIQUE KEY uk_user_dish (user_id, similar_user_id, dish_name),
                                                                                  FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE,
                                                                                  FOREIGN KEY (similar_user_id) REFERENCES user(id) ON DELETE CASCADE,
                                                                                  INDEX idx_user (user_id)
                           ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT '基于相似用户的菜品推荐表'
                           """)

            # 5. 相似标签状态表（核心：存储用户是否移除相似推荐标签）
            cursor.execute("""
                           CREATE TABLE IF NOT EXISTS user_similar_tags_state (
                                                                                  id INT AUTO_INCREMENT PRIMARY KEY,
                                                                                  user_id INT NOT NULL COMMENT '用户ID',
                                                                                  is_removed BOOLEAN NOT NULL DEFAULT FALSE COMMENT '是否移除相似推荐标签',
                                                                                  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                                                                                  UNIQUE KEY uk_user (user_id),
                                                                                  FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE
                           ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT '用户相似推荐标签状态表'
                           """)

            # 6. [新增] 标签定义表
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS tags (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    tag_name VARCHAR(50) NOT NULL UNIQUE,
                    layer_level INT NOT NULL COMMENT '1:基础属性, 2:生活方式, 3:饮食偏好',
                    category VARCHAR(50) COMMENT '如: 视觉偏好, 场景需求'
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            """)

            # 7. [新增] 用户画像-标签关联表
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS user_profile_tags (
                    user_id INT,
                    tag_id INT,
                    score FLOAT DEFAULT 0,
                    is_explicit BOOLEAN DEFAULT FALSE COMMENT '是否用户自选',
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    PRIMARY KEY (user_id, tag_id),
                    FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE,
                    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            """)

            # 8. 修复历史字段（兼容旧数据）
            cursor.execute("SHOW COLUMNS FROM user LIKE 'age'")
            age_col = cursor.fetchone()
            if age_col and age_col['Type'].startswith('int'):
                cursor.execute("ALTER TABLE user MODIFY COLUMN age VARCHAR(20) NULL COMMENT '年龄段（如18-25）'")

            # 9. [新增] 初始化标签数据
            cursor.execute("SELECT COUNT(*) as count FROM tags")
            if cursor.fetchone()['count'] == 0:
                for layer, name, cat in SYSTEM_TAGS_CONFIG:
                    cursor.execute("INSERT IGNORE INTO tags (layer_level, tag_name, category) VALUES (%s, %s, %s)", (layer, name, cat))

            # 10. 创建默认管理员
            cursor.execute("SELECT id FROM user WHERE user_name = 'admin'")
            if not cursor.fetchone():
                admin_pwd = bcrypt.hashpw("admin123".encode(), bcrypt.gensalt()).decode()
                cursor.execute("""
                               INSERT INTO user (user_name, pass_word, role)
                               VALUES ('admin', %s, 'admin')
                               """, (admin_pwd,))
                app.logger.info("默认管理员创建完成：admin/admin123")

        app.logger.info("数据库初始化完成（含画像标签体系）")
    except Exception as e:
        app.logger.error(f"初始化数据库失败: {str(e)}")
        raise

def create_user_database(username):
    """创建用户专属数据库（含菜品统计、菜系权重表）"""
    safe_username = re.sub(r'[^a-zA-Z0-9_]', '_', username)
    db_name = f"user_{safe_username}_stats"
    try:
        with db_connection(server_config) as (conn, cursor):
            # 检查数据库是否已存在
            cursor.execute(f"SHOW DATABASES LIKE '{db_name}'")
            if cursor.fetchone():
                app.logger.info(f"数据库 {db_name} 已存在")
                return db_name

            # 创建数据库并初始化表
            cursor.execute(f"CREATE DATABASE {db_name}")
            cursor.execute(f"USE {db_name}")

            # 菜品点击表
            cursor.execute("""
                           CREATE TABLE IF NOT EXISTS dish_click (
                                                                     id INT AUTO_INCREMENT PRIMARY KEY,
                                                                     dish_name VARCHAR(255) NOT NULL UNIQUE,
                                                                     total_click INT NOT NULL DEFAULT 0,
                                                                     created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                           )
                           """)

            # 菜品停留时间表
            cursor.execute("""
                           CREATE TABLE IF NOT EXISTS dish_view_time (
                                                                         id INT AUTO_INCREMENT PRIMARY KEY,
                                                                         dish_name VARCHAR(255) NOT NULL UNIQUE,
                                                                         total_view_time DECIMAL(10,2) DEFAULT 0.00,
                                                                         view_count INT DEFAULT 0,
                                                                         FOREIGN KEY (dish_name) REFERENCES dish_click(dish_name)
                                                                             ON DELETE CASCADE ON UPDATE CASCADE
                           )
                           """)

            # 菜系权重表
            cursor.execute("""
                           CREATE TABLE IF NOT EXISTS user_cuisine_weights (
                                                                               id INT AUTO_INCREMENT PRIMARY KEY,
                                                                               cuisine_tag VARCHAR(50) NOT NULL UNIQUE COMMENT '菜系标签',
                                                                               weight FLOAT NOT NULL DEFAULT 0.0,
                                                                               updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                           )
                           """)

            # 初始化默认菜系权重
            init_cuisines = [
                {"cuisine_tag": "川菜", "weight": 30},
                {"cuisine_tag": "西餐", "weight": 30},
                {"cuisine_tag": "素食", "weight": 30},
                {"cuisine_tag": "甜点", "weight": 30},
                {"cuisine_tag": "日韩料理", "weight": 30},
                {"cuisine_tag": "东南亚菜", "weight": 30},
                {"cuisine_tag": "粤菜", "weight": 30},
                {"cuisine_tag": "家常菜", "weight": 30}
            ]
            for cuisine in init_cuisines:
                cursor.execute("""
                               INSERT INTO user_cuisine_weights (cuisine_tag, weight)
                               VALUES (%s, %s)
                               """, (cuisine["cuisine_tag"], cuisine["weight"]))

        app.logger.info(f"用户数据库 {db_name} 创建成功（含初始化菜系数据）")
        return db_name
    except Exception as e:
        app.logger.error(f"创建数据库失败: {str(e)}")
        return None

def get_user_dish_stats_on_login(user_db_name):
    """登录时读取用户菜品统计数据"""
    if not user_db_name:
        app.logger.warning("用户专属数据库名为空，无法读取菜品数据")
        return []

    user_db_config = server_config.copy()
    user_db_config['database'] = user_db_name

    try:
        with db_connection(user_db_config) as (conn, cursor):
            cursor.execute("""
                           SELECT
                               dc.dish_name,
                               dc.total_click AS total_click,
                               COALESCE(SUM(dvt.total_view_time), 0) AS total_view_time,
                               COALESCE(SUM(dvt.view_count), 0) AS total_view_count,
                               MAX(dc.created_at) AS latest_operate_time
                           FROM dish_click dc
                                    LEFT JOIN dish_view_time dvt ON dc.dish_name = dvt.dish_name
                           GROUP BY dc.dish_name
                           ORDER BY latest_operate_time DESC
                           """)
            dish_stats = cursor.fetchall()

            formatted_stats = []
            for dish in dish_stats:
                formatted_stats.append({
                    "dish_name": dish["dish_name"] or "未知菜品",
                    "total_click": int(dish["total_click"]) if dish["total_click"] else 0,
                    "total_view_time": round(float(dish["total_view_time"]), 2),
                    "total_view_count": int(dish["total_view_count"]) if dish["total_view_count"] else 0,
                    "latest_operate_time": dish["latest_operate_time"].strftime("%Y-%m-%d %H:%M:%S")
                    if dish["latest_operate_time"] else "无记录"
                })

            app.logger.info(f"用户数据库[{user_db_name}]读取菜品数据成功，共{len(formatted_stats)}条")
            return formatted_stats

    except mysql.connector.Error as e:
        if "Unknown database" in str(e):
            app.logger.info(f"用户数据库[{user_db_name}]尚未创建（新用户），暂无数据")
            return []
        app.logger.error(f"读取菜品数据失败: {str(e)}")
        return []
    except Exception as e:
        app.logger.error(f"读取菜品数据异常: {str(e)}")
        return []

def get_user_cuisine_weights(user_db_name):
    """读取用户专属菜系权重数据"""
    if not user_db_name:
        app.logger.warning("用户专属数据库名为空，无法读取权值数据")
        return []

    user_db_config = server_config.copy()
    user_db_config['database'] = user_db_name

    try:
        with db_connection(user_db_config) as (conn, cursor):
            cursor.execute("""
                           SELECT
                               cuisine_tag,
                               weight,
                               DATE_FORMAT(updated_at, '%Y-%m-%d %H:%M:%S') AS updated_at
                           FROM user_cuisine_weights
                           ORDER BY weight DESC
                           """)
            weights = cursor.fetchall()

            formatted_weights = []
            for item in weights:
                formatted_weights.append({
                    "cuisine_tag": item["cuisine_tag"] or "未知菜系",
                    "weight": round(float(item["weight"]), 2),
                    "updated_at": item["updated_at"] or "无记录"
                })

            app.logger.info(f"用户数据库[{user_db_name}]读取菜系权值数据成功，共{len(formatted_weights)}条")
            return formatted_weights

    except mysql.connector.Error as e:
        if "Unknown database" in str(e):
            app.logger.info(f"用户数据库[{user_db_name}]尚未创建（新用户），暂无权值数据")
            return []
        app.logger.error(f"读取权值数据失败: {str(e)}")
        return []
    except Exception as e:
        app.logger.error(f"读取权值数据异常: {str(e)}")
        return []

# ===================== [新增] AI 核心画像分析引擎 =====================
def analyze_user_profile_engine(user_id):
    """
    计算用户画像：1. 显式标签 2. 隐式反推
    """
    profile_data = {
        'explicit_tags': [],
        'inferred_traits': [], # AI反推结果
    }
    
    try:
        with db_connection(config) as (conn, cursor):
            # 1. 获取显式标签 (用户自选)
            cursor.execute("""
                SELECT t.tag_name, t.category 
                FROM user_profile_tags upt 
                JOIN tags t ON upt.tag_id = t.id 
                WHERE upt.user_id = %s AND upt.is_explicit = 1
            """, (user_id,))
            profile_data['explicit_tags'] = cursor.fetchall()
            
            # 2. 获取所有高分标签 (包括饮食行为产生的隐式分)
            cursor.execute("""
                SELECT t.tag_name, upt.score 
                FROM user_profile_tags upt 
                JOIN tags t ON upt.tag_id = t.id 
                WHERE upt.user_id = %s AND upt.score > 0
            """, (user_id,))
            all_user_tags = {row['tag_name']: row['score'] for row in cursor.fetchall()}

        # 3. 执行反推逻辑 (基于 INFERENCE_RULES)
        inferred_scores = {}
        for dimension, rules in INFERENCE_RULES.items():
            for tag_key, (trait_name, weight) in rules.items():
                if tag_key in all_user_tags and all_user_tags[tag_key] > 0:
                    score = all_user_tags[tag_key] * weight # 标签分数 * 规则权重
                    inferred_scores[trait_name] = inferred_scores.get(trait_name, 0) + score
        
        # 4. 筛选高分反推结果
        if inferred_scores:
            sorted_traits = sorted(inferred_scores.items(), key=lambda x: x[1], reverse=True)
            # 取前3个最显著的特征
            profile_data['inferred_traits'] = [{'trait': k, 'score': round(v, 1)} for k, v in sorted_traits[:3] if v >= 10]
        
        if not profile_data['inferred_traits']:
             profile_data['inferred_traits'] = [{'trait': '尚无足够行为数据进行AI分析', 'score': 0}]
        
        return profile_data

    except Exception as e:
        app.logger.error(f"画像分析失败: {e}")
        return profile_data

# ===================== 辅助工具函数 =====================
def is_valid_phone(phone):
    """验证手机号格式"""
    return re.match(r'^1[3-9]\d{9}$', phone) is not None

def encrypt_password(password):
    """密码加密（bcrypt）"""
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()

def get_phone_city(phone):
    """获取手机号归属地（本地库+第三方API）"""
    phone = phone.strip() if phone else ""
    if len(phone) == 11 and is_valid_phone(phone):
        phone_prefix = phone[:7]
    elif len(phone) == 7 and phone.isdigit():
        phone_prefix = phone
    else:
        return "未知城市"

    # 先查本地库
    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT province, city FROM phone_segment
                           WHERE prefix = %s LIMIT 1
                           """, (phone_prefix,))
            result = cursor.fetchone()
            if result:
                return f"{result['province']}{result['city']}"
    except Exception as e:
        app.logger.error(f"本地查询失败：{str(e)}")

    # 本地库无数据，调用第三方API
    if len(phone) == 11:
        phone_info = get_phone_info_from_api(phone)
        if phone_info:
            save_phone_segment_to_db(phone_info)
            return f"{phone_info['province']}{phone_info['city']}"

    return "未知城市"

def get_phone_info_from_api(phone):
    """调用第三方API获取手机号归属地"""
    if not is_valid_phone(phone):
        app.logger.warning(f"无效手机号：{phone}")
        return None

    params = {
        "phone": phone,
        "key": JUHE_APPKEY,
        "dtype": "json"
    }

    try:
        response = requests.get(JUHE_PHONE_API_URL, params=params, timeout=3)
        response.raise_for_status()
        result = response.json()

        if result.get("error_code") == 0 and "result" in result:
            data = result["result"]
            return {
                "prefix": phone[:7],
                "province": data.get("province", ""),
                "city": data.get("city", ""),
                "operator": data.get("company", "")
            }
        else:
            app.logger.error(f"API错误：{result.get('error_code')} - {result.get('reason')}")
            return None
    except requests.exceptions.Timeout:
        app.logger.error("API请求超时")
        return None
    except requests.exceptions.ConnectionError:
        app.logger.error("API连接失败")
        return None
    except Exception as e:
        app.logger.error(f"API调用异常：{str(e)}")
        return None

def save_phone_segment_to_db(phone_info):
    """保存手机号段到本地库"""
    if not phone_info or not all(k in phone_info for k in ["prefix", "province", "city"]):
        return False

    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           INSERT INTO phone_segment (prefix, province, city, operator)
                           VALUES (%s, %s, %s, %s)
                           ON DUPLICATE KEY UPDATE
                                                province = VALUES(province),
                                                city = VALUES(city),
                                                operator = VALUES(operator),
                                                update_time = CURRENT_TIMESTAMP
                           """, (
                               phone_info["prefix"],
                               phone_info["province"],
                               phone_info["city"],
                               phone_info.get("operator", "")
                           ))
        return True
    except Exception as e:
        app.logger.error(f"存储号段失败：{str(e)}")
        return False

# ===================== 相似用户与推荐逻辑 =====================
def calculate_user_attr_similarity(user1, user2):
    """计算两个用户的属性相似度（性别、年龄段、地区、职业）"""
    if user1['id'] == user2['id']:
        return {'similarity': 0.0, 'match_fields': []}

    # 属性权重配置
    attr_weights = {
        'sex': 25,
        'age_range': 25,
        'localplace': 30,
        'occupation': 20
    }
    total_similarity = 0.0
    match_fields = []

    # 性别匹配
    if user1['sex'] and user2['sex'] and user1['sex'] == user2['sex']:
        total_similarity += attr_weights['sex']
        match_fields.append('性别')

    # 年龄段匹配
    if user1['age'] and user2['age'] and user1['age'] == user2['age']:
        total_similarity += attr_weights['age_range']
        match_fields.append(f'年龄段({user1["age"]})')

    # 地区匹配（提取城市级匹配）
    def extract_city(localplace):
        if not localplace:
            return ''
        city_pattern = r'([^省市区]+[市区])'
        match = re.search(city_pattern, localplace)
        return match.group(1) if match else localplace.strip()

    user1_city = extract_city(user1['localplace'])
    user2_city = extract_city(user2['localplace'])
    if user1['localplace'] and user2['localplace'] and user1_city == user2_city:
        total_similarity += attr_weights['localplace']
        match_fields.append(f'地区({user1_city})')

    # 职业匹配（包含关系也视为匹配）
    if user1['occupation'] and user2['occupation']:
        if (user1['occupation'] in user2['occupation']) or (user2['occupation'] in user1['occupation']):
            total_similarity += attr_weights['occupation']
            match_fields.append(f'职业({user1["occupation"]}/{user2["occupation"]})')

    return {
        'similarity': round(total_similarity, 1),
        'match_fields': match_fields,
        'source_user_id': user1['id'],
        'target_user_id': user2['id']
    }

def save_user_similarity(similarity_list):
    """保存用户相似度关系到数据库"""
    if not similarity_list:
        return

    try:
        with db_connection(config) as (conn, cursor):
            for sim in similarity_list:
                match_fields_str = ','.join(sim['match_fields']) if sim['match_fields'] else '无'
                cursor.execute("""
                               INSERT INTO user_similarity (
                                   source_user_id, target_user_id, similarity, match_fields
                               ) VALUES (%s, %s, %s, %s)
                               ON DUPLICATE KEY UPDATE
                                                    similarity = VALUES(similarity),
                                                    match_fields = VALUES(match_fields),
                                                    updated_at = CURRENT_TIMESTAMP
                               """, (
                                   sim['source_user_id'],
                                   sim['target_user_id'],
                                   sim['similarity'],
                                   match_fields_str
                               ))
        app.logger.info(f"成功保存/更新{len(similarity_list)}条用户相似度关系")
    except Exception as e:
        app.logger.error(f"保存用户相似度失败: {str(e)}")
        raise

def save_similar_user_recommended_dishes(target_user_id, similar_users):
    """保存相似用户的推荐菜品到数据库"""
    if not similar_users:
        return

    try:
        with db_connection(config) as (conn, cursor):
            for sim in similar_users:
                similar_user_id = sim['target_user_id']
                similarity = sim['similarity']

                # 获取相似用户的专属数据库
                cursor.execute("SELECT db_name FROM user WHERE id = %s", (similar_user_id,))
                similar_user_db = cursor.fetchone()
                if not similar_user_db or not similar_user_db['db_name']:
                    continue

                # 读取相似用户的热门菜品（Top3）
                user_db_config = server_config.copy()
                user_db_config['database'] = similar_user_db['db_name']
                with db_connection(user_db_config) as (user_conn, user_cursor):
                    user_cursor.execute("""
                                        SELECT dish_name, total_click
                                        FROM dish_click
                                        ORDER BY total_click DESC
                                        LIMIT 3
                                        """)
                    top3_dishes = user_cursor.fetchall()

                # 保存推荐菜品
                if top3_dishes:
                    for dish in top3_dishes:
                        cursor.execute("""
                                       INSERT INTO user_recommended_dishes (
                                           user_id, similar_user_id, dish_name, dish_click_count, similarity
                                       ) VALUES (%s, %s, %s, %s, %s)
                                       ON DUPLICATE KEY UPDATE
                                                            dish_click_count = VALUES(dish_click_count),
                                                            similarity = VALUES(similarity)
                                       """, (
                                           target_user_id,
                                           similar_user_id,
                                           dish['dish_name'],
                                           dish['total_click'],
                                           similarity
                                       ))
        app.logger.info(f"成功为用户[{target_user_id}]保存相似用户推荐菜品")
    except Exception as e:
        app.logger.error(f"保存推荐菜品失败: {str(e)}")
        raise

# ===================== 装饰器 =====================
def admin_required(f):
    """管理员权限装饰器"""
    @wraps(f)
    def decorated(*args, **kwargs):
        if 'username' not in session or 'role' not in session:
            return jsonify({'error': '请先登录'}), 401
        if session['role'] != 'admin':
            return jsonify({'error': '无管理员权限'}), 403
        return f(*args, **kwargs)
    return decorated

# ===================== 页面路由 =====================
@app.route('/')
def index():
    if 'username' in session and 'role' in session:
        return redirect(url_for('admin_dashboard')) if session['role'] == 'admin' else redirect(url_for('next_page'))
    # [修改] 指向新的 Untitled-3.html (建议重命名为 login_register.html)
    return render_template('Untitled-3.html')

@app.route('/register_page')
def register_page():
    return render_template('register.html')

@app.route('/admin_dashboard')
@admin_required
def admin_dashboard():
    """管理员面板"""
    return render_template('admin.html')

@app.route('/next_page')
def next_page():
    """用户首页（登录后跳转）"""
    if 'username' not in session:
        return redirect(url_for('index'))
    if session['role'] == 'admin':
        return redirect(url_for('admin_dashboard'))
    return render_template('show.html')

# 1. 验证码相关
@app.route('/send_verify_code', methods=['POST'])
def send_verify_code():
    """发送手机验证码"""
    try:
        data = request.get_json()
        phone = data.get('phone', '').strip()

        if not is_valid_phone(phone):
            app.logger.warning("手机号格式错误")
            return jsonify({'success': False, 'message': '请输入正确的11位手机号'})

        # 验证发送频率和次数
        if phone in verify_codes:
            code, expire_time, send_count = verify_codes[phone]
            if send_count >= MAX_SEND_COUNT:
                return jsonify({'success': False, 'message': '验证码发送过于频繁，请稍后再试'})
            if datetime.now() < expire_time - timedelta(seconds=SEND_INTERVAL):
                return jsonify({'success': False, 'message': '请在60秒后再发送验证码'})

        # 生成验证码并缓存
        code = str(random.randint(100000, 999999))
        expire_time = datetime.now() + timedelta(minutes=2)
        send_count = verify_codes[phone][2] + 1 if phone in verify_codes else 1
        verify_codes[phone] = (code, expire_time, send_count)

        app.logger.info(f"向手机号 {phone} 发送验证码，次数：{send_count}")
        return jsonify({
            'success': True,
            'message': '验证码已发送',
            'expire_seconds': 120,
            'verify_code': code  # 开发测试用，生产环境删除
        })
    except Exception as e:
        app.logger.error(f"发送验证码失败: {str(e)}")
        return jsonify({'success': False, 'message': '发送失败'})

@app.route('/verify_code', methods=['POST'])
def verify_code():
    """验证手机验证码"""
    try:
        data = request.get_json()
        phone = data.get('phone', '').strip()
        code = data.get('code', '').strip()

        if not phone or not code:
            return jsonify({'success': False, 'message': '参数不能为空'})

        if phone not in verify_codes:
            return jsonify({'success': False, 'message': '请先获取验证码'})

        stored_code, expire_time, send_count = verify_codes[phone]
        if datetime.now() > expire_time:
            del verify_codes[phone]
            return jsonify({'success': False, 'message': '验证码已过期'})

        if code == stored_code:
            del verify_codes[phone]
            return jsonify({'success': True, 'message': '验证成功'})
        else:
            return jsonify({'success': False, 'message': '验证码错误'})
    except Exception as e:
        app.logger.error(f"验证验证码失败: {str(e)}")
        return jsonify({'success': False, 'message': '验证失败'})

# ===================== [新增] 接口：获取注册标签 =====================
@app.route('/get_tags_for_register', methods=['GET'])
def get_tags_for_register():
    """获取Layer 2的兴趣标签供前端选择"""
    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("SELECT id, tag_name, category FROM tags WHERE layer_level = 2")
            tags = cursor.fetchall()
        return jsonify({'success': True, 'tags': tags})
    except Exception as e:
        app.logger.error(f"获取标签失败: {str(e)}")
        return jsonify({'success': False, 'message': str(e)})

# 2. 注册登录
@app.route('/register', methods=['POST'])
def register():
    """用户注册 [升级：支持兴趣标签]"""
    try:
        data = request.get_json()
        username = data.get('username', '').strip()
        password = data.get('password', '').strip()
        selected_tags = data.get('selected_tags', []) # 接收前端传来的标签ID列表

        if not username or not password:
            return jsonify({'success': False, 'message': '用户名和密码不能为空'})

        # 验证额外参数
        sex = data.get('sex', '').strip()
        age_range = data.get('age', '').strip()
        localplace = data.get('localplace', '').strip()
        phone = data.get('phone', '').strip()
        occupation = data.get('occupation', '').strip()

        if age_range and not re.match(r'^\d+.*', age_range): # 宽松匹配如 "90后"
             pass 
        if phone and not is_valid_phone(phone):
            return jsonify({'success': False, 'message': '手机号格式错误'})

        # 密码长度验证
        if len(password) < 6:
            return jsonify({'success': False, 'message': '密码长度不能少于6位'})

        # 检查用户名是否已存在
        with db_connection(config) as (conn, cursor):
            cursor.execute('SELECT id FROM user WHERE user_name = %s', (username,))
            if cursor.fetchone():
                return jsonify({'success': False, 'message': '用户名已存在'})

            # 创建用户专属数据库
            db_name = create_user_database(username)
            if not db_name:
                return jsonify({'success': False, 'message': '创建数据库失败'})

            # 插入用户数据
            phone_city = get_phone_city(phone) if phone else ""
            encrypted_pwd = encrypt_password(password)
            cursor.execute("""
                           INSERT INTO user (
                               user_name, pass_word, db_name, sex, age, localplace,
                               phone, phone_city, occupation, role
                           ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                           """, (
                               username, encrypted_pwd, db_name, sex,
                               age_range, localplace, phone, phone_city, occupation, 'normal'
                           ))
            user_id = cursor.lastrowid

            # 初始化相似标签状态（默认不移除）
            cursor.execute("""
                           INSERT INTO user_similar_tags_state (user_id, is_removed)
                           VALUES (%s, FALSE)
                           """, (user_id,))
            
            # [新增] 保存选中的兴趣标签 (显式画像)
            if selected_tags:
                for tag_id in selected_tags:
                    cursor.execute("""
                        INSERT INTO user_profile_tags (user_id, tag_id, score, is_explicit)
                        VALUES (%s, %s, 10.0, TRUE)
                    """, (user_id, tag_id))

        # 计算与历史用户的相似度并生成推荐
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT id, user_name, db_name, sex, age, localplace, occupation
                           FROM user WHERE id = %s
                           """, (user_id,))
            new_user = cursor.fetchone()

        similar_users = []
        if new_user:
            with db_connection(config) as (conn, cursor):
                cursor.execute("SELECT id, sex, age, localplace, occupation FROM user WHERE id != %s", (new_user['id'],))
                history_users = cursor.fetchall()

            for hist_user in history_users:
                sim_result = calculate_user_attr_similarity(new_user, hist_user)
                if sim_result['similarity'] >= 80.0:
                    similar_users.append(sim_result)

            if similar_users:
                save_user_similarity(similar_users)
                save_similar_user_recommended_dishes(new_user['id'], similar_users)

        app.logger.info(f"用户 {username} 注册成功，ID: {user_id}，相似用户数: {len(similar_users)}")
        return jsonify({
            'success': True,
            'message': '注册成功',
            'user_id': user_id,
            'similar_user_count': len(similar_users)
        })
    except Exception as e:
        app.logger.error(f"注册失败: {str(e)}")
        return jsonify({'success': False, 'message': f'服务器错误: {str(e)}'})

@app.route('/login', methods=['POST'])
def login():
    """用户登录（支持JSON和表单提交）"""
    try:
        # 兼容JSON和表单数据
        if request.is_json:
            data = request.get_json()
            username = data.get('username', '').strip()
            password = data.get('password', '').strip()
        else:
            username = request.form.get('username', '').strip()
            password = request.form.get('password', '').strip()

        if not username or not password:
            return jsonify({"status": "fail", "message": "用户名或密码不能为空"})

        # 验证用户信息
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT id, user_name, pass_word, db_name, role, phone, phone_city, occupation, age
                           FROM user WHERE user_name = %s
                           """, (username,))
            user = cursor.fetchone()

        if user and bcrypt.checkpw(password.encode(), user['pass_word'].encode()):
            # 保存会话信息
            session.permanent = True
            session['db_name'] = user['db_name']
            session['username'] = username
            session['role'] = user['role']
            session['phone'] = user['phone']
            session['phone_city'] = user['phone_city']
            session['occupation'] = user['occupation']
            session['user_id'] = user['id']
            session['age_range'] = user['age']

            # 加载用户数据（菜品统计、菜系权重）
            if user['role'] != 'admin' and user['db_name']:
                dish_stats = get_user_dish_stats_on_login(user['db_name'])
                session['dish_stats'] = dish_stats
                cuisine_weights = get_user_cuisine_weights(user['db_name'])
                session['cuisine_weights'] = cuisine_weights

            # 处理相似用户推荐
            if user['role'] != 'admin':
                with db_connection(config) as (conn, cursor):
                    cursor.execute("""
                                   SELECT id, user_name, sex, age, localplace, occupation
                                   FROM user WHERE id = %s
                                   """, (user['id'],))
                    current_user = cursor.fetchone()

                with db_connection(config) as (conn, cursor):
                    cursor.execute("SELECT id, sex, age, localplace, occupation FROM user WHERE id != %s", (current_user['id'],))
                    history_users = cursor.fetchall()

                similar_users = []
                for hist_user in history_users:
                    sim_result = calculate_user_attr_similarity(current_user, hist_user)
                    if sim_result['similarity'] >= 80.0:
                        similar_users.append(sim_result)

                if similar_users:
                    save_user_similarity(similar_users)
                    save_similar_user_recommended_dishes(current_user['id'], similar_users)
                    session['similar_user_count'] = len(similar_users)
                else:
                    session['similar_user_count'] = 0

            # 登录成功响应
            redirect_url = url_for('admin_dashboard') if user['role'] == 'admin' else url_for('next_page')
            return jsonify({
                "status": "success",
                "username": username,
                "redirect_url": redirect_url,
                "message": "登录成功"
            })
        else:
            app.logger.warning(f"用户 {username} 登录失败")
            return jsonify({"status": "fail", "message": "用户名或密码错误"})
    except Exception as e:
        app.logger.error(f"登录失败: {str(e)}")
        return jsonify({"status": "fail", "message": f"服务器错误: {str(e)}"})

@app.route('/api/logout', methods=['GET', 'POST'])
def logout():
    """用户登出（清除会话和Cookie）"""
    # 日志记录
    user = session.get('username', '未登录用户')
    user_id = session.get('user_id', '未知ID')
    app.logger.info(f"用户登出 - 用户名: {user}, 用户ID: {user_id}")

    # 清除会话
    session.clear()
    session.modified = True

    # 构建响应
    if request.headers.get('X-Requested-With') == 'XMLHttpRequest':
        response = jsonify({
            'status': 'success',
            'message': '已成功登出',
            'redirect_url': url_for('index')
        })
    else:
        response = redirect(url_for('index'))

    # 清除Cookie
    if 'session' in request.cookies:
        response.set_cookie('session', '', expires=0, path='/')

    return response

# 3. 用户数据接口
@app.route('/get_login_dish_stats', methods=['GET'])
def get_login_dish_stats():
    """获取登录用户的菜品统计数据"""
    if 'username' not in session:
        return jsonify({'error': '请先登录'}), 401

    dish_stats = session.get('dish_stats', [])
    return jsonify({
        'status': 'success',
        'dish_stats': dish_stats,
        'count': len(dish_stats)
    })

@app.route('/get_user_weights', methods=['GET'])
def get_user_weights():
    """获取用户专属菜系权重"""
    if 'username' not in session:
        return jsonify({'status': 'fail', 'message': '请先登录'}), 401

    try:
        db_name = session.get('db_name')
        if not db_name:
            return jsonify({'status': 'fail', 'message': '用户数据未初始化'})

        weights = get_user_cuisine_weights(db_name)
        return jsonify({'status': 'success', 'weights': weights})
    except Exception as e:
        app.logger.error(f"获取用户权重失败: {str(e)}")
        return jsonify({'status': 'fail', 'message': str(e)}), 500

@app.route('/update_cuisine_weight', methods=['POST'])
def update_cuisine_weight():
    """更新菜系权重（单个）"""
    try:
        if 'db_name' not in session:
            return jsonify({'error': '请先登录'}), 401

        data = request.get_json()
        cuisine_tag = data.get('cuisine_tag', '').strip()
        new_weight = float(data.get('new_weight', 0))

        if not cuisine_tag or new_weight < 0 or new_weight > 100:
            return jsonify({'error': '菜系标签不能为空且权值需在0-100之间'}), 400

        # 更新数据库
        with db_connection(get_user_db_config()) as (conn, cursor):
            # 确保菜系存在
            cursor.execute("""
                           INSERT INTO user_cuisine_weights (cuisine_tag, weight)
                           VALUES (%s, 0)
                           ON DUPLICATE KEY UPDATE weight = weight
                           """, (cuisine_tag,))

            # 更新权重
            cursor.execute("""
                           UPDATE user_cuisine_weights
                           SET weight = %s, updated_at = CURRENT_TIMESTAMP
                           WHERE cuisine_tag = %s
                           """, (new_weight, cuisine_tag))

        # 更新会话缓存
        if 'cuisine_weights' in session:
            weights = session['cuisine_weights']
            updated = False
            for item in weights:
                if item['cuisine_tag'] == cuisine_tag:
                    item['weight'] = round(new_weight, 2)
                    item['updated_at'] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                    updated = True
                    break
            if not updated:
                weights.append({
                    "cuisine_tag": cuisine_tag,
                    "weight": round(new_weight, 2),
                    "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                })
            session['cuisine_weights'] = weights

        app.logger.info(f"菜系[{cuisine_tag}]权值更新成功，新权值：{new_weight}")
        return jsonify({'status': 'success', 'message': '权值已更新'})
    except Exception as e:
        app.logger.error(f"更新权值失败: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/batch_save_weights', methods=['POST'])
def batch_save_weights():
    """批量更新菜系权重"""
    if 'db_name' not in session:
        return jsonify({'error': '请先登录'}), 401

    data = request.get_json()
    weights = data.get('weights', [])
    if not isinstance(weights, list) or len(weights) == 0:
        return jsonify({'error': '无效的权重数据'}), 400

    try:
        with db_connection(get_user_db_config()) as (conn, cursor):
            for item in weights:
                cuisine_tag = item.get('cuisine_tag', '').strip()
                new_weight = float(item.get('new_weight', 0))
                if not cuisine_tag or new_weight < 0 or new_weight > 100:
                    continue

                # 确保菜系存在
                cursor.execute("""
                               INSERT INTO user_cuisine_weights (cuisine_tag, weight)
                               VALUES (%s, 0)
                               ON DUPLICATE KEY UPDATE weight = weight
                               """, (cuisine_tag,))

                # 更新权重
                cursor.execute("""
                               UPDATE user_cuisine_weights
                               SET weight = %s, updated_at = CURRENT_TIMESTAMP
                               WHERE cuisine_tag = %s
                               """, (new_weight, cuisine_tag))

        return jsonify({'status': 'success', 'message': '批量权重已更新'})
    except Exception as e:
        app.logger.error(f"批量保存权重失败: {str(e)}")
        return jsonify({'error': str(e)}), 500

# 4. 相似用户与推荐接口
@app.route('/get_similar_users', methods=['GET'])
def get_similar_users():
    """获取当前用户的相似用户列表"""
    if 'user_id' not in session:
        return jsonify({'status': 'fail', 'message': '请先登录'}), 401

    current_user_id = session['user_id']
    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT
                               us.source_user_id,
                               us.target_user_id,
                               us.similarity,
                               us.match_fields,
                               us.created_at,
                               u1.user_name AS source_user_name,
                               u2.user_name AS target_user_name,
                               u2.phone AS target_user_phone,
                               u2.occupation AS target_user_occupation,
                               u2.age AS target_user_age
                           FROM user_similarity us
                                    LEFT JOIN user u1 ON us.source_user_id = u1.id
                                    LEFT JOIN user u2 ON us.target_user_id = u2.id
                           WHERE (us.source_user_id = %s OR us.target_user_id = %s)
                             AND us.similarity >= 80.0
                           ORDER BY us.similarity DESC
                           """, (current_user_id, current_user_id))
            similar_relations = cursor.fetchall()

        formatted_similar_users = []
        for relation in similar_relations:
            # 区分源用户和目标用户
            if relation['source_user_id'] == current_user_id:
                similar_user_id = relation['target_user_id']
                similar_user_name = relation['target_user_name']
                similar_user_age = relation['target_user_age']
            else:
                similar_user_id = relation['source_user_id']
                similar_user_name = relation['source_user_name']
                similar_user_age = relation['target_user_age']

            # 格式化手机号（只显示后4位）
            phone = relation['target_user_phone'] or ''
            phone_last_four = phone[-4:] if len(phone) >= 4 else '未知'

            formatted_similar_users.append({
                'similar_user_id': similar_user_id,
                'similar_user_name': similar_user_name,
                'similar_user_age': similar_user_age or '未填写',
                'similarity': relation['similarity'],
                'match_fields': relation['match_fields'].split(',') if relation['match_fields'] else [],
                'occupation': relation['target_user_occupation'] or '未填写',
                'phone_last_four': phone_last_four,
                'created_at': relation['created_at'].strftime("%Y-%m-%d %H:%M:%S")
            })

        return jsonify({
            'status': 'success',
            'similar_user_count': len(formatted_similar_users),
            'similar_users': formatted_similar_users
        })
    except Exception as e:
        app.logger.error(f"获取相似用户列表失败: {str(e)}")
        return jsonify({'status': 'fail', 'message': str(e)}), 500

@app.route('/get_similar_user_recommendations', methods=['GET'])
def get_similar_user_recommendations():
    """获取相似用户推荐菜品"""
    if 'user_id' not in session:
        return jsonify({'status': 'fail', 'message': '请先登录'}), 401

    current_user_id = session['user_id']
    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT
                               dish_name,
                               SUM(dish_click_count) AS total_click,
                               AVG(similarity) AS avg_similarity,
                               GROUP_CONCAT(DISTINCT similar_user_id) AS similar_user_ids
                           FROM user_recommended_dishes
                           WHERE user_id = %s
                           GROUP BY dish_name
                           ORDER BY total_click DESC
                           LIMIT 3
                           """, (current_user_id,))
            recommended_dishes = cursor.fetchall()

        formatted_dishes = []
        for dish in recommended_dishes:
            similar_user_count = len(dish['similar_user_ids'].split(',')) if dish['similar_user_ids'] else 0
            formatted_dishes.append({
                'dish_name': dish['dish_name'],
                'total_click': int(dish['total_click']),
                'avg_similarity': round(float(dish['avg_similarity']), 1),
                'similar_user_count': similar_user_count,
                'recommend_reason': f"来自{similar_user_count}个相似用户的热门选择"
            })

        return jsonify({
            'status': 'success',
            'recommended_dish_count': len(formatted_dishes),
            'recommended_dishes': formatted_dishes
        })
    except Exception as e:
        app.logger.error(f"获取推荐菜品失败: {str(e)}")
        return jsonify({'status': 'fail', 'message': str(e)}), 500

# 5. 相似标签状态接口（核心：与前端同步是否移除相似标签）
@app.route('/get_user_similar_tag_status', methods=['GET'])
def get_user_similar_tag_status():
    """获取用户的相似标签移除状态"""
    if 'user_id' not in session:
        return jsonify({'status': 'fail', 'message': '请先登录'}), 401

    current_user_id = session['user_id']
    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT is_removed
                           FROM user_similar_tags_state
                           WHERE user_id = %s
                           """, (current_user_id,))
            result = cursor.fetchone()

            if result:
                is_removed = result['is_removed']
            else:
                # 兼容旧用户（未初始化状态），默认不移除
                cursor.execute("""
                               INSERT INTO user_similar_tags_state (user_id, is_removed)
                               VALUES (%s, FALSE)
                               """, (current_user_id,))
                is_removed = False

        return jsonify({
            'status': 'success',
            'status_value': is_removed  # 前端约定字段名
        })
    except Exception as e:
        app.logger.error(f"获取标签状态失败: {str(e)}")
        return jsonify({'status': 'fail', 'message': str(e)}), 500

@app.route('/update_user_similar_tag_status', methods=['POST'])
def update_user_similar_tag_status():
    """更新用户的相似标签移除状态"""
    if 'user_id' not in session:
        return jsonify({'status': 'fail', 'message': '请先登录'}), 401

    current_user_id = session['user_id']
    data = request.get_json()
    is_removed = data.get('status', False)  # 接收前端传递的状态

    try:
        with db_connection(config) as (conn, cursor):
            # 更新状态（不存在则插入）
            cursor.execute("""
                           UPDATE user_similar_tags_state
                           SET is_removed = %s, updated_at = CURRENT_TIMESTAMP
                           WHERE user_id = %s
                           """, (is_removed, current_user_id))

            if cursor.rowcount == 0:
                cursor.execute("""
                               INSERT INTO user_similar_tags_state (user_id, is_removed)
                               VALUES (%s, %s)
                               """, (current_user_id, is_removed))

        return jsonify({'status': 'success', 'message': '标签状态已同步到服务器'})
    except Exception as e:
        app.logger.error(f"更新标签状态失败: {str(e)}")
        return jsonify({'status': 'fail', 'message': str(e)}), 500

# 6. 菜品行为记录接口 [核心修改：增加点击即画像逻辑]
@app.route('/record_view_count', methods=['POST'])
def record_view_count():
    """记录菜品点击次数 & 自动打标"""
    try:
        if 'db_name' not in session:
            return jsonify({'error': '请先登录'}), 401

        data = request.get_json()
        dish_name = data.get('dish_name', '').strip()
        if not dish_name:
            return jsonify({'error': '菜品名称不能为空'}), 400

        # 1. 基础点击记录（记录到用户专属库）
        with db_connection(get_user_db_config()) as (conn, cursor):
            cursor.execute("""
                           INSERT INTO dish_click (dish_name, total_click)
                           VALUES (%s, 1)
                           ON DUPLICATE KEY UPDATE total_click = total_click + 1
                           """, (dish_name,))

        # 2. [新增] 实时画像打标（记录到主库画像表）
        user_id = session['user_id']
        mapped_tags = []
        # 查找该菜品对应的标签
        for d_name, tags in DISH_TAG_MAP.items():
            if d_name == dish_name: # 精确匹配
                mapped_tags = tags
                break
        
        if mapped_tags:
            with db_connection(config) as (conn, cursor):
                for t_name in mapped_tags:
                    cursor.execute("SELECT id FROM tags WHERE tag_name=%s", (t_name,))
                    res = cursor.fetchone()
                    if res:
                        # 给用户标签加分 (每次点击 +1 分)
                        cursor.execute("""
                            INSERT INTO user_profile_tags (user_id, tag_id, score) VALUES (%s, %s, 1)
                            ON DUPLICATE KEY UPDATE score = score + 1
                        """, (user_id, res['id']))

        app.logger.info(f"菜品 {dish_name} 点击次数记录成功")
        return jsonify({'status': 'success', 'message': '数据已更新', 'tags_updated': mapped_tags})
    except Exception as e:
        app.logger.error(f"记录失败: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/record_view_time', methods=['POST'])
def record_view_time():
    """记录菜品停留时间"""
    try:
        if 'db_name' not in session:
            return jsonify({'error': '请先登录'}), 401

        data = request.get_json()
        dish_name = data.get('dish_name', '').strip()
        view_time = float(data.get('view_time', 0))
        if not dish_name or view_time <= 0:
            return jsonify({'error': '参数错误'}), 400

        with db_connection(get_user_db_config()) as (conn, cursor):
            # 确保菜品存在于click表
            cursor.execute("""
                           INSERT INTO dish_click (dish_name, total_click)
                           VALUES (%s, 0)
                           ON DUPLICATE KEY UPDATE total_click = total_click
                           """, (dish_name,))

            # 更新停留时间
            cursor.execute("""
                           INSERT INTO dish_view_time (dish_name, total_view_time, view_count)
                           VALUES (%s, %s, 1)
                           ON DUPLICATE KEY UPDATE
                                                total_view_time = total_view_time + %s,
                                                view_count = view_count + 1
                           """, (dish_name, view_time, view_time))

        app.logger.info(f"菜品 {dish_name} 停留时间记录成功，时长：{view_time} 秒")
        return jsonify({'status': 'success', 'message': '数据已更新'})
    except Exception as e:
        app.logger.error(f"记录停留时间失败: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/batch_record_views', methods=['POST'])
def batch_record_views():
    """批量记录菜品行为（点击+停留时间）"""
    try:
        if 'db_name' not in session:
            return jsonify({'error': '请先登录'}), 401

        data = request.get_json()
        views = data.get('views', [])
        if not views:
            return jsonify({'error': '无数据可同步'}), 400

        with db_connection(get_user_db_config()) as (conn, cursor):
            for view in views:
                dish_name = view.get('dish_name', '').strip()
                if not dish_name:
                    continue

                # 记录点击次数
                cursor.execute("""
                               INSERT INTO dish_click (dish_name, total_click)
                               VALUES (%s, 1)
                               ON DUPLICATE KEY UPDATE total_click = total_click + 1
                               """, (dish_name,))

                # 记录停留时间（如有）
                view_time = view.get('view_time', 0)
                if view_time > 0:
                    cursor.execute("""
                                   INSERT INTO dish_view_time (dish_name, total_view_time, view_count)
                                   VALUES (%s, %s, 1)
                                   ON DUPLICATE KEY UPDATE
                                                        total_view_time = total_view_time + %s,
                                                        view_count = view_count + 1
                                   """, (dish_name, view_time, view_time))

        app.logger.info(f"批量同步 {len(views)} 条数据成功")
        return jsonify({'status': 'success', 'synced_count': len(views)})
    except Exception as e:
        app.logger.error(f"批量同步失败: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/get_all_user_dish_ranking', methods=['GET'])
def get_all_user_dish_ranking():
    """获取所有用户的菜品行为数据（用于前端排行榜）- 聚合所有用户的点击和查看时长"""
    try:
        # 1. 获取所有普通用户（排除管理员）
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT id, user_name, db_name
                           FROM user
                           WHERE role = 'normal' AND db_name IS NOT NULL AND db_name != ''
                           """)
            normal_users = cursor.fetchall()

        app.logger.info(f"找到{len(normal_users)}个普通用户，开始聚合菜品数据")
        if not normal_users:
            app.logger.warning("无普通用户，返回空排行数据")
            return jsonify({
                'status': 'success',
                'ranking_data': []
            })

        # 2. 聚合所有用户的菜品数据（key：标准化后的菜品名，value：{total_click, total_view_time}）
        dish_ranking = {}
        for user in normal_users:
            user_id = user['id']
            user_name = user['user_name']
            user_db_name = user['db_name']
            app.logger.info(f"开始处理用户[{user_id}-{user_name}]的数据库：{user_db_name}")

            user_db_config = server_config.copy()
            user_db_config['database'] = user_db_name

            try:
                # 连接当前用户的专属数据库，查询菜品数据（强制读取click和view_time表）
                with db_connection(user_db_config) as (user_conn, user_cursor):
                    # 先查询dish_click表所有数据（确保不遗漏）
                    user_cursor.execute("SELECT dish_name, total_click FROM dish_click")
                    click_data = user_cursor.fetchall()
                    app.logger.info(f"用户[{user_name}]的dish_click表共{len(click_data)}条数据")

                    # 再查询dish_view_time表所有数据
                    user_cursor.execute("SELECT dish_name, total_view_time FROM dish_view_time")
                    view_time_data = user_cursor.fetchall()
                    app.logger.info(f"用户[{user_name}]的dish_view_time表共{len(view_time_data)}条数据")

                    # 构建当前用户的菜品数据映射（key：标准化菜品名）
                    user_dish_map = {}
                    # 先处理点击数据
                    for click in click_data:
                        # 标准化菜品名：去除前后空格、统一为中文
                        dish_name = click['dish_name'].strip().strip('\u200b').strip('\u3000')  # 去除普通空格、零宽空格、全角空格
                        if not dish_name:
                            app.logger.warning(f"用户[{user_name}]的dish_click表存在空菜品名，跳过")
                            continue
                        # 初始化菜品数据
                        if dish_name not in user_dish_map:
                            user_dish_map[dish_name] = {
                                'total_click': 0,
                                'total_view_time': 0.0
                            }
                        # 累加点击次数（确保不为None）
                        user_dish_map[dish_name]['total_click'] = click['total_click'] or 0

                    # 再处理停留时间数据（关联菜品名）
                    for view_time in view_time_data:
                        dish_name = view_time['dish_name'].strip().strip('\u200b').strip('\u3000')
                        if not dish_name:
                            app.logger.warning(f"用户[{user_name}]的dish_view_time表存在空菜品名，跳过")
                            continue
                        if dish_name not in user_dish_map:
                            # 若view_time表有菜品，但click表没有，初始化点击次数为0
                            user_dish_map[dish_name] = {
                                'total_click': 0,
                                'total_view_time': 0.0
                            }
                        # 累加停留时间（确保不为None，转为float）
                        user_dish_map[dish_name]['total_view_time'] += float(view_time['total_view_time'] or 0.0)

                    # 3. 将当前用户的菜品数据累加到总聚合结果
                    for dish_name, dish_info in user_dish_map.items():
                        if dish_name not in dish_ranking:
                            dish_ranking[dish_name] = {
                                'dish_name': dish_name,
                                'total_click': 0,
                                'total_view_time': 0.0
                            }
                        # 累加总点击和总停留时间
                        dish_ranking[dish_name]['total_click'] += dish_info['total_click']
                        dish_ranking[dish_name]['total_view_time'] += round(dish_info['total_view_time'], 2)

                    app.logger.info(f"用户[{user_name}]成功贡献{len(user_dish_map)}个菜品的聚合数据")

            except mysql.connector.Error as e:
                # 打印详细错误，不忽略（方便定位问题）
                app.logger.error(f"查询用户[{user_name}]的数据库[{user_db_name}]失败: {str(e)}")
                continue  # 跳过该用户，继续聚合其他用户
            except Exception as e:
                app.logger.error(f"处理用户[{user_name}]数据时异常: {str(e)}")
                continue

        # 4. 格式化结果（转为列表，保留两位小数，按总点击降序排序）
        ranking_data = []
        for dish_name, dish_info in dish_ranking.items():
            # 过滤无效数据（点击和停留时间都为0的菜品）
            if dish_info['total_click'] <= 0 and dish_info['total_view_time'] <= 0.01:
                app.logger.warning(f"过滤无效菜品数据：{dish_name}（点击：{dish_info['total_click']}，时长：{dish_info['total_view_time']}）")
                continue
            ranking_data.append({
                'dish_name': dish_name,
                'total_click': int(dish_info['total_click']),
                'total_view_time': round(dish_info['total_view_time'], 2)
            })

        # 按总点击降序排序（确保前端拿到的是有序数据）
        ranking_data.sort(key=lambda x: x['total_click'], reverse=True)

        app.logger.info(f"聚合完成：共{len(ranking_data)}个有效菜品的排行榜数据")
        app.logger.debug(f"排行榜完整数据：{ranking_data}")  # 打印完整数据（调试用）
        return jsonify({
            'status': 'success',
            'ranking_data': ranking_data,
            'debug_info': {  # 新增调试信息，帮助定位
                'normal_user_count': len(normal_users),
                'total_dish_count': len(ranking_data)
            }
        })

    except Exception as e:
        app.logger.error(f"获取全量菜品排行榜数据失败: {str(e)}", exc_info=True)  # 打印堆栈信息
        return jsonify({
            'status': 'fail',
            'message': str(e),
            'ranking_data': []
        }), 500

# 8. 用户行为预测接口（新增，用于向前端提供历史用户行为数据）
@app.route('/get_all_user_behavior', methods=['GET'])
def get_all_user_behavior():
    """获取所有历史用户的行为数据，用于前端行为预测算法"""
    # 验证登录状态（仅允许普通用户访问，管理员禁止）
    if 'username' not in session or session.get('role') == 'admin':
        return jsonify({
            'status': 'fail',
            'message': '仅登录用户可访问历史行为数据'
        }), 403

    try:
        # 1. 获取所有普通用户（排除管理员和未创建专属数据库的用户）
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT user_name, db_name
                           FROM user
                           WHERE role = 'normal'
                             AND db_name IS NOT NULL
                             AND db_name != ''
                           """)
            normal_users = cursor.fetchall()

        if not normal_users:
            return jsonify({
                'status': 'success',
                'history_users': []
            })

        # 2. 遍历每个用户，聚合其行为数据（点击、停留时间、喜欢）
        history_users = []
        for user in normal_users:
            username = user['user_name']
            user_db_name = user['db_name']
            user_behavior = {
                'viewCounts': {},    # 各菜系点击次数：{川菜: 5, 粤菜: 3, ...}
                'viewTimes': {},     # 各菜系停留时间（秒）：{川菜: 120, 粤菜: 60, ...}
                'likeCounts': {}     # 各菜系喜欢次数（预留字段，当前基于点击频次推断）
            }

            try:
                # 连接当前用户的专属数据库
                user_db_config = server_config.copy()
                user_db_config['database'] = user_db_name
                with db_connection(user_db_config) as (user_conn, user_cursor):
                    # 2.1 查询所有菜品的点击和停留时间数据
                    user_cursor.execute("""
                                        SELECT
                                            dc.dish_name,
                                            dc.total_click,
                                            COALESCE(dvt.total_view_time, 0) AS total_view_time
                                        FROM dish_click dc
                                                 LEFT JOIN dish_view_time dvt
                                                           ON dc.dish_name = dvt.dish_name
                                        """)
                    dish_behavior = user_cursor.fetchall()

                # 2.2 按菜系聚合行为数据（需关联菜品与菜系的映射关系）
                # 注意：此处需从全量菜品数据中获取菜品对应的菜系
                # 由于全量菜品数据存储在前端dishes.json，后端暂存一份简化映射（可后续优化为数据库存储）
                dish_to_cuisine = {
                    # 对应前端DEFAULT_DISHES的菜品-菜系映射，可根据实际菜品数据扩展
                    "麻婆豆腐": "川菜",
                    "水煮鱼": "川菜",
                    "白切鸡": "粤菜",
                    "广东靓汤": "粤菜",
                    "番茄炒蛋": "家常菜",
                    "清炒时蔬": "家常菜"
                }

                # 遍历菜品行为数据，按菜系聚合
                for dish in dish_behavior:
                    dish_name = dish['dish_name'].strip()
                    cuisine = dish_to_cuisine.get(dish_name, "未知菜系")
                    click_count = dish['total_click'] or 0
                    view_time = round(float(dish['total_view_time']), 2) or 0

                    # 更新点击次数（viewCounts）
                    if cuisine in user_behavior['viewCounts']:
                        user_behavior['viewCounts'][cuisine] += click_count
                    else:
                        user_behavior['viewCounts'][cuisine] = click_count

                    # 更新停留时间（viewTimes）
                    if cuisine in user_behavior['viewTimes']:
                        user_behavior['viewTimes'][cuisine] += view_time
                    else:
                        user_behavior['viewTimes'][cuisine] = view_time

                    # 简化处理：点击次数≥3次视为喜欢，每次喜欢计1次（可后续扩展为明确的喜欢按钮记录）
                    like_count = 1 if click_count >= 3 else 0
                    if cuisine in user_behavior['likeCounts']:
                        user_behavior['likeCounts'][cuisine] += like_count
                    else:
                        user_behavior['likeCounts'][cuisine] = like_count

                # 添加当前用户的行为数据到历史列表
                history_users.append({
                    'username': username,
                    'behavior': user_behavior
                })

            except Exception as e:
                # 单个用户数据获取失败，跳过该用户，不影响整体结果
                app.logger.error(f"获取用户[{username}]行为数据失败: {str(e)}")
                continue

        # 3. 返回格式化后的历史用户行为数据
        return jsonify({
            'status': 'success',
            'history_users': history_users,
            'count': len(history_users)
        })

    except Exception as e:
        app.logger.error(f"获取所有用户行为数据失败: {str(e)}")
        return jsonify({
            'status': 'fail',
            'message': str(e),
            'history_users': []
        }), 500
    # 7. 管理员接口
@app.route('/admin/get_all_users', methods=['GET'])
@admin_required
def get_all_users():
    """管理员获取所有用户列表"""
    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT id, user_name, role, phone, phone_city, occupation, age,
                                  DATE_FORMAT(created_at, '%Y-%m-%d') AS created_at
                           FROM user ORDER BY id
                           """)
            users = cursor.fetchall()
        return jsonify({
            'status': 'success',
            'user_count': len(users),
            'users': users
        })
    except Exception as e:
        app.logger.error(f"获取所有用户失败: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/admin/get_user_table', methods=['GET'])
@admin_required
def get_user_table():
    """管理员获取完整用户信息"""
    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT id, user_name, role, phone, phone_city, occupation, age,
                                  DATE_FORMAT(created_at, '%Y-%m-%d') AS created_at,
                                  db_name, sex, localplace
                           FROM user ORDER BY id
                           """)
            users = cursor.fetchall()
        return jsonify({'status': 'success', 'users': users, 'user_count': len(users)})
    except Exception as e:
        app.logger.error(f"获取用户列表失败: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/admin/get_user_dish/<int:user_id>', methods=['GET'])
@admin_required
def get_user_dish(user_id):
    """管理员获取指定用户的菜品数据"""
    try:
        with db_connection(config) as (conn, cursor):
            cursor.execute("""
                           SELECT user_name, db_name, occupation, phone, age
                           FROM user
                           WHERE id = %s
                           """, (user_id,))
            user_info = cursor.fetchone()
            if not user_info:
                return jsonify({'status': 'fail', 'message': '用户不存在'})

        # 读取用户专属数据库的菜品数据
        db_config = server_config.copy()
        db_config['database'] = user_info['db_name']
        with db_connection(db_config) as (dish_conn, dish_cursor):
            dish_cursor.execute("""
                                SELECT
                                    dc.dish_name,
                                    dc.total_click AS total_click,
                                    COALESCE(SUM(dvt.total_view_time), 0) AS total_view_time,
                                    COALESCE(SUM(dvt.view_count), 0) AS total_view_count,
                                    MAX(DATE_FORMAT(dc.created_at, '%Y-%m-%d')) AS created_at
                                FROM dish_click dc
                                         LEFT JOIN dish_view_time dvt ON dc.dish_name = dvt.dish_name
                                GROUP BY dc.dish_name
                                ORDER BY dc.created_at
                                """)
            dish_data = dish_cursor.fetchall()

            # 格式化数据
            for dish in dish_data:
                dish['total_view_time'] = float(dish['total_view_time']) if dish['total_view_time'] else 0.00
                dish['total_click'] = dish['total_click'] or 0
                dish['total_view_count'] = dish['total_view_count'] or 0

        # 格式化手机号（只显示后4位）
        phone = user_info['phone'] or ''
        lastFour = phone[-4:] if len(phone) >= 4 else phone

        return jsonify({
            'status': 'success',
            'target_user': {
                'user_name': user_info['user_name'],
                'occupation': user_info['occupation'] or '未填写',
                'age_range': user_info['age'] or '未填写',
                'phone_last_four': lastFour
            },
            'dish_data': dish_data,
            'dish_count': len(dish_data)
        })
    except Exception as e:
        app.logger.error(f"获取用户菜品数据失败: {str(e)}")
        return jsonify({'error': str(e)}), 500

@app.route('/admin/get_all_similar_users', methods=['GET'])
@admin_required
def get_all_similar_users():
    """管理员获取所有用户的相似关系"""
    try:
        with db_connection(config) as (conn, cursor):
            # 获取所有用户基础信息
            cursor.execute("""
                           SELECT id, user_name, phone, phone_city
                           FROM user
                           """)
            users = cursor.fetchall()
            user_map = {}
            for u in users:
                phone = u['phone'] or ''
                last_four = phone[-4:] if len(phone)>=4 else ''
                user_map[u['id']] = {
                    'user_name': u['user_name'],
                    'phone_last_four': last_four,
                    'phone_city': u['phone_city'] or '未知'
                }

            # 获取相似度≥80的关系
            cursor.execute("""
                           SELECT source_user_id, target_user_id
                           FROM user_similarity
                           WHERE similarity >= 80.0
                           """)
            pairs = cursor.fetchall()

            # 聚合相似关系
            aggregated = {}
            for p in pairs:
                source_id = p['source_user_id']
                target_id = p['target_user_id']

                if source_id not in aggregated:
                    user_info = user_map.get(source_id, {})
                    aggregated[source_id] = {
                        'user_id': source_id,
                        'user_name': user_info.get('user_name', f'未知用户({source_id})'),
                        'phone_last_four': user_info.get('phone_last_four', '-'),
                        'phone_city': user_info.get('phone_city', '未知'),
                        'similar_ids': set(),
                        'similar_count': 0
                    }

                aggregated[source_id]['similar_ids'].add(target_id)

            # 格式化结果
            result = []
            for user in aggregated.values():
                user['similar_ids'] = sorted(user['similar_ids'])
                user['similar_count'] = len(user['similar_ids'])
                result.append(user)

            result.sort(key=lambda x: x['user_id'])

            return jsonify({
                'status': 'success',
                'aggregated_users': result
            })

    except Exception as e:
        app.logger.error(f"获取相似用户列表失败: {str(e)}")
        return jsonify({'status': 'error', 'message': str(e)}), 500

# ===================== [新增] AI 画像查询接口 =====================
@app.route('/get_ai_inferred_profile', methods=['GET'])
def get_ai_inferred_profile():
    if 'user_id' not in session: return jsonify({'status': 'fail', 'message': '未登录'}), 401
    profile = analyze_user_profile_engine(session['user_id'])
    return jsonify({'status': 'success', 'data': profile})

# ===================== 启动服务 =====================
if __name__ == "__main__":
    # 初始化数据库（首次启动自动创建所有表）
    init_database()
    # 启动服务（绑定指定IP和端口，与前端配置一致）
    app.run(host="10.20.233.161", port=5000, debug=True)