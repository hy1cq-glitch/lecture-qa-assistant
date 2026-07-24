# 课堂问答助手 (Lecture Q&A Assistant)

## 项目简介
一个AI驱动的课堂问题管理系统，帮助学生在课堂上提交问题，使用AWS Bedrock自动聚合相似问题，并为教授提供有序的问题队列。

## 功能特点
- 📝 学生实时提交问题
- 🤖 AI自动识别和聚合相似问题
- 📊 按热度自动排序问题
- 👨‍🏫 教授友好的问题管理界面

## 技术栈
- **后端**: Node.js + Express
- **前端**: HTML + JavaScript + CSS
- **AI**: AWS Bedrock (Claude模型)
- **存储**: 内存存储（可扩展到数据库）

## 快速开始

### 1. 安装依赖
```bash
npm install
```

### 2. 配置AWS凭证
确保你的AWS凭证已配置（使用workshop提供的凭证）

### 3. 启动服务器
```bash
npm start
```

### 4. 访问应用
- 学生页面: http://localhost:3000/student.html
- 教授页面: http://localhost:3000/professor.html

## 项目结构
```
lecture-qa-assistant/
├── server.js              # Express服务器和API端点
├── bedrock-service.js     # AWS Bedrock集成
├── public/
│   ├── student.html       # 学生提问界面
│   ├── professor.html     # 教授管理界面
│   └── styles.css         # 样式文件
├── package.json
└── README.md
```

## API端点
- `POST /api/questions` - 提交新问题
- `GET /api/questions` - 获取所有问题（聚合后）
- `POST /api/questions/:id/upvote` - 给问题点赞

## Demo演示要点
1. 展示学生如何快速提交问题
2. 演示AI自动识别相似问题
3. 展示教授界面的问题优先级排序
4. 说明如何减少重复提问，提高课堂效率
