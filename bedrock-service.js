const { BedrockRuntimeClient, InvokeModelCommand } = require('@aws-sdk/client-bedrock-runtime');

class BedrockService {
  constructor() {
    const config = { region: process.env.AWS_REGION || 'us-east-1' };
    if (process.env.AWS_SESSION_TOKEN) {
      config.credentials = {
        accessKeyId:     process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        sessionToken:    process.env.AWS_SESSION_TOKEN
      };
    }
    this.client = new BedrockRuntimeClient(config);
    this.modelId = process.env.BEDROCK_MODEL_ID || 'anthropic.claude-3-sonnet-20240229-v1:0';
  }

  // ─── 核心：调用 Bedrock 模型 ─────────────────────────────────
  async invokeModel(prompt, systemPrompt = null, maxTokens = 500) {
    let payload;
    const modelId = this.modelId;

    if (modelId.startsWith('amazon.nova')) {
      // Amazon Nova 格式
      payload = {
        schemaVersion: 'messages-v1',
        messages: [{ role: 'user', content: [{ text: prompt }] }],
        inferenceConfig: { maxTokens: maxTokens }
      };
      if (systemPrompt) payload.system = [{ text: systemPrompt }];
    } else {
      // Anthropic Claude 格式
      payload = {
        anthropic_version: 'bedrock-2023-05-31',
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }]
      };
      if (systemPrompt) payload.system = systemPrompt;
    }

    const command = new InvokeModelCommand({
      modelId: modelId,
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify(payload)
    });

    const response = await this.client.send(command);
    const body = JSON.parse(new TextDecoder().decode(response.body));

    // 两种格式的响应解析
    if (body.output && body.output.message) {
      return body.output.message.content[0].text; // Nova
    }
    return body.content[0].text; // Claude
  }

  // ─── 本地关键词相似度（不调用 Bedrock，无限流）──────────────
  areQuestionsSimilarLocal(q1, q2) {
    const tokenize = str => str.toLowerCase()
      .replace(/[^\u4e00-\u9fa5a-z0-9]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length >= 2);

    const words1 = new Set(tokenize(q1));
    const words2 = new Set(tokenize(q2));

    let matches = 0;
    words1.forEach(w => { if (words2.has(w)) matches++; });

    // 交集 / 并集 >= 0.3 视为相似
    const union = new Set([...words1, ...words2]).size;
    return union > 0 && (matches / union) >= 0.3;
  }

  // ─── 聚合相似问题组（纯本地，0次 Bedrock 调用）──────────────
  async clusterQuestions(questions) {
    if (questions.length === 0) return [];

    const clusters = [];
    const processed = new Set();

    for (let i = 0; i < questions.length; i++) {
      if (processed.has(i)) continue;
      const cluster = { questions: [questions[i]] };

      for (let j = i + 1; j < questions.length; j++) {
        if (processed.has(j)) continue;
        if (this.areQuestionsSimilarLocal(questions[i].text, questions[j].text)) {
          cluster.questions.push(questions[j]);
          processed.add(j);
        }
      }

      processed.add(i);
      clusters.push(cluster);
    }

    return clusters;
  }

  // ─── 综合问题文本（本地拼接，不调用 Bedrock）────────────────
  async generateClusteredQuestion(questions) {
    if (questions.length === 1) return questions[0];
    // 直接用第一个问题作为代表，附上人数
    return questions[0];
  }

  // ─── AI 回答：优先调用 Strands Agent ─────────────────────────
  async generateAnswer(question) {
    // 先尝试 Strands Agent（Python）
    try {
      const answer = await this.callStrandsAgent(question);
      if (answer) return { answer };
    } catch (e) {
      console.error('Strands Agent 失败，降级到直接 Bedrock 调用:', e.message);
    }

    // 降级：直接调用 Bedrock
    const system = '你是一位专业、耐心的老师。用清晰简洁的语言直接回答学生的问题，重点突出，条理清楚。回答150字以内。';
    try {
      const answer = await this.invokeModel(
        `学生的问题是：${question}\n\n请回答这个问题。`,
        system, 400
      );
      return { answer: answer.trim() };
    } catch (err) {
      console.error('Bedrock 直接调用也失败:', err.message);
      return { answer: '（AI 暂时无法响应，请稍后重试）' };
    }
  }

  // ─── 调用 Strands Agent（Python 子进程）────────────────────
  callStrandsAgent(question) {
    const { execFile } = require('child_process');
    const path = require('path');
    const scriptPath = path.join(__dirname, 'strands_agent.py');

    return new Promise((resolve, reject) => {
      execFile('python', [scriptPath, question], {
        timeout: 30000,
        env: { ...process.env }
      }, (error, stdout, stderr) => {
        if (error) return reject(new Error(error.message));
        try {
          const result = JSON.parse(stdout.trim());
          if (result.success) resolve(result.answer);
          else reject(new Error(result.error || 'Agent 返回失败'));
        } catch (e) {
          reject(new Error('解析 Agent 输出失败: ' + stdout));
        }
      });
    });
  }
}

module.exports = BedrockService;
