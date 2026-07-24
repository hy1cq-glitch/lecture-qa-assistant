require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const http = require('http');
const { WebSocketServer } = require('ws');
const rateLimit = require('express-rate-limit');
const BedrockService = require('./bedrock-service');

const app = express();
const PORT = process.env.PORT || 3000;
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// ─── 积分规则 ────────────────────────────────────────────────────
const POINTS = {
  ASK_QUESTION:    10,
  GET_UPVOTE:       5,
  GET_ANSWERED:    15,
  SUBMIT_ANSWER:    8,   // 互助答：提交答案
  ANSWER_UPVOTED:   3,   // 互助答：答案被点赞
};

// ─── 内存存储 ────────────────────────────────────────────────────
let questions         = [];
let questionIdCounter = 1;
let answers           = [];   // 互助答：{ id, questionId, text, authorName, upvotes, timestamp }
let answerIdCounter   = 1;
let scores            = {};   // { name: { points, questions, upvotes, answered, answersGiven } }
let aiAnswerCache     = {};   // { questionId: [{ style, label, emoji, answer }] }
let clusterCache      = null; // 聚合结果缓存
let clusterCacheKey   = '';   // 用问题ID列表作为缓存key

// ─── 积分工具 ────────────────────────────────────────────────────
function ensureStudent(name) {
  if (!scores[name]) scores[name] = { points: 0, questions: 0, upvotes: 0, answered: 0, answersGiven: 0 };
}
function addPoints(name, delta, reason) {
  ensureStudent(name);
  scores[name].points += delta;
  if (reason === 'ask')          scores[name].questions++;
  if (reason === 'upvote')       scores[name].upvotes++;
  if (reason === 'answered')     scores[name].answered++;
  if (reason === 'submitAnswer') scores[name].answersGiven++;
}
function getLeaderboard() {
  return Object.entries(scores)
    .map(([name, s]) => ({ name, ...s }))
    .sort((a, b) => b.points - a.points)
    .slice(0, 10);
}

// ─── WebSocket 广播 ──────────────────────────────────────────────
function broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(c => { if (c.readyState === 1) c.send(msg); });
}
function broadcastLeaderboard() {
  broadcast({ type: 'leaderboard', data: getLeaderboard() });
}

wss.on('connection', ws => {
  ws.send(JSON.stringify({ type: 'leaderboard', data: getLeaderboard() }));
  ws.on('close', () => {});
});

// ─── 中间件 ──────────────────────────────────────────────────────
app.use(cors());
app.use(bodyParser.json());
app.use(express.static('public'));

// 频率限制：每个IP每分钟最多30次请求
const limiter = rateLimit({ windowMs: 60000, max: 30, message: { error: '请求太频繁，请稍后再试' } });
app.use('/api/', limiter);

const bedrockService = new BedrockService();

// HTML 转义防 XSS
function escapeHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ════════════════════════════════════════════════════════════════
//  问题 API
// ════════════════════════════════════════════════════════════════

// 提交新问题
app.post('/api/questions', async (req, res) => {
  try {
    const { text, studentName } = req.body;
    if (!text?.trim()) return res.status(400).json({ error: '问题不能为空' });

    const name = escapeHtml((studentName || '匿名学生').trim());
    const q = {
      id: questionIdCounter++, text: escapeHtml(text.trim()), studentName: name,
      timestamp: new Date().toISOString(), upvotes: 1, answered: false
    };
    questions.push(q);
    addPoints(name, POINTS.ASK_QUESTION, 'ask');

    broadcast({ type: 'new_question', question: q });
    broadcastLeaderboard();

    res.json({ success: true, question: q, pointsEarned: POINTS.ASK_QUESTION });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: '提交失败' });
  }
});

// 获取所有问题（聚合后）
app.get('/api/questions', async (req, res) => {
  try {
    // 缓存：如果问题列表没变，直接返回缓存
    const currentKey = questions.map(q => q.id).join(',');
    if (clusterCacheKey === currentKey && clusterCache) {
      console.log('使用聚合缓存，避免重复调用 Bedrock');
      return res.json({ success: true, questions: clusterCache, total: clusterCache.length });
    }

    const clusters = await bedrockService.clusterQuestions(questions);
    const aggregated = await Promise.all(clusters.map(async cluster => {
      const texts = cluster.questions.map(q => q.text);
      const clusteredText = await bedrockService.generateClusteredQuestion(texts);
      const totalUpvotes = cluster.questions.reduce((s, q) => s + q.upvotes, 0);
      const primaryId = cluster.questions[0].id;
      const questionAnswers = answers.filter(a => cluster.questions.some(q => q.id === a.questionId));
      return {
        id: primaryId,
        originalQuestions: cluster.questions,
        clusteredText,
        studentCount: cluster.questions.length,
        students: cluster.questions.map(q => q.studentName),
        upvotes: totalUpvotes,
        timestamp: cluster.questions[0].timestamp,
        answered: cluster.questions[0].answered,
        aiAnswers: aiAnswerCache[primaryId] || null,
        peerAnswers: questionAnswers.sort((a, b) => b.upvotes - a.upvotes)
      };
    }));
    aggregated.sort((a, b) => b.upvotes - a.upvotes);

    // 更新缓存
    clusterCache = aggregated;
    clusterCacheKey = currentKey;

    res.json({ success: true, questions: aggregated, total: aggregated.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: '获取失败' });
  }
});

// 点赞问题
app.post('/api/questions/:id/upvote', (req, res) => {
  const q = questions.find(q => q.id === parseInt(req.params.id));
  if (!q) return res.status(404).json({ error: '问题不存在' });
  q.upvotes++;
  addPoints(q.studentName, POINTS.GET_UPVOTE, 'upvote');
  clusterCache = null; // 失效缓存，让下次重新聚合
  broadcast({ type: 'upvote', questionId: q.id, upvotes: q.upvotes });
  broadcastLeaderboard();
  res.json({ success: true, question: q, pointsAwarded: { student: q.studentName, points: POINTS.GET_UPVOTE } });
});

// 标记已回答
app.post('/api/questions/:id/answer', (req, res) => {
  const qIndex = questions.findIndex(q => q.id === parseInt(req.params.id));
  if (qIndex === -1) return res.status(404).json({ error: '问题不存在' });
  const q = questions[qIndex];
  addPoints(q.studentName, POINTS.GET_ANSWERED, 'answered');
  // 删除该问题
  questions.splice(qIndex, 1);
  clusterCache = null; // 失效缓存
  broadcast({ type: 'answered', questionId: q.id });
  broadcastLeaderboard();
  res.json({ success: true, pointsAwarded: { student: q.studentName, points: POINTS.GET_ANSWERED } });
});

// 清空所有问题
app.delete('/api/questions', (req, res) => {
  questions = []; questionIdCounter = 1;
  answers   = []; answerIdCounter   = 1;
  scores    = {}; aiAnswerCache     = {};
  clusterCache = null; clusterCacheKey = ''; // 清空缓存
  broadcast({ type: 'cleared' });
  broadcastLeaderboard();
  res.json({ success: true });
});

// ════════════════════════════════════════════════════════════════
//  三风格 AI 回答 API
// ════════════════════════════════════════════════════════════════
app.post('/api/questions/:id/ai-answer', async (req, res) => {
  try {
    const questionId = parseInt(req.params.id);
    const q = questions.find(q => q.id === questionId);
    if (!q) return res.status(404).json({ error: '问题不存在' });

    // 如果缓存中已有，直接返回
    if (aiAnswerCache[questionId]) {
      return res.json({ success: true, answer: aiAnswerCache[questionId].answer });
    }

    console.log(`生成AI回答: ${q.text}`);
    const result = await bedrockService.generateAnswer(q.text);
    aiAnswerCache[questionId] = result;

    broadcast({ type: 'ai_answers', questionId, answer: result.answer });

    res.json({ success: true, answer: result.answer });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'AI 回答生成失败' });
  }
});

// ════════════════════════════════════════════════════════════════
//  互助答 API
// ════════════════════════════════════════════════════════════════

// 提交互助答
app.post('/api/questions/:id/peer-answers', (req, res) => {
  try {
    const questionId = parseInt(req.params.id);
    const q = questions.find(q => q.id === questionId);
    if (!q) return res.status(404).json({ error: '问题不存在' });

    const { text, authorName } = req.body;
    if (!text?.trim()) return res.status(400).json({ error: '答案不能为空' });

    const name = (authorName || '匿名同学').trim();
    const answer = {
      id: answerIdCounter++, questionId,
      text: text.trim(), authorName: name,
      upvotes: 0, timestamp: new Date().toISOString()
    };
    answers.push(answer);

    // 积分：提交互助答 +8
    addPoints(name, POINTS.SUBMIT_ANSWER, 'submitAnswer');

    broadcast({ type: 'peer_answer', questionId, answer });
    broadcastLeaderboard();

    res.json({ success: true, answer, pointsEarned: POINTS.SUBMIT_ANSWER });
  } catch (err) {
    res.status(500).json({ error: '提交失败' });
  }
});

// 点赞互助答
app.post('/api/peer-answers/:id/upvote', (req, res) => {
  try {
    const a = answers.find(a => a.id === parseInt(req.params.id));
    if (!a) return res.status(404).json({ error: '答案不存在' });

    a.upvotes++;
    addPoints(a.authorName, POINTS.ANSWER_UPVOTED, 'upvote');

    broadcast({ type: 'peer_answer_upvote', answerId: a.id, questionId: a.questionId, upvotes: a.upvotes });
    broadcastLeaderboard();

    res.json({ success: true, answer: a, pointsAwarded: { student: a.authorName, points: POINTS.ANSWER_UPVOTED } });
  } catch (err) {
    res.status(500).json({ error: '点赞失败' });
  }
});

// ════════════════════════════════════════════════════════════════
//  统计 / 词云 / 排行榜
// ════════════════════════════════════════════════════════════════
app.get('/api/stats', (req, res) => {
  res.json({
    totalQuestions:    questions.length,
    answeredQuestions: questions.filter(q => q.answered).length,
    unansweredQuestions: questions.filter(q => !q.answered).length,
    uniqueStudents:    new Set(questions.map(q => q.studentName)).size,
    totalPeerAnswers:  answers.length
  });
});

app.get('/api/words', (req, res) => {
  const words = {};
  questions.forEach(q => {
    q.text.split(/\s+|，|。|？|！|、|,|\?|!/).forEach(w => {
      w = w.trim();
      if (w.length >= 2) words[w] = (words[w] || 0) + 1;
    });
  });
  res.json({ words });
});

app.get('/api/leaderboard', (req, res) => {
  res.json({ leaderboard: getLeaderboard() });
});

// ────────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 课堂问答助手服务器启动成功!`);
  console.log(`📚 学生: http://localhost:${PORT}/student.html`);
  console.log(`👨‍🏫 教授: http://localhost:${PORT}/professor.html`);
  console.log(`积分: 提问+${POINTS.ASK_QUESTION} 被赞+${POINTS.GET_UPVOTE} 被答+${POINTS.GET_ANSWERED} 互助答+${POINTS.SUBMIT_ANSWER} 答案被赞+${POINTS.ANSWER_UPVOTED}`);
});
