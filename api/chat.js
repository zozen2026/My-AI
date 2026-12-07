const GROQ_API_KEY =
  typeof process.env.GROQ_API_KEY === "string" ? process.env.GROQ_API_KEY.trim() : "";

const GEMINI_API_KEY =
  typeof process.env.GEMINI_API_KEY === "string" ? process.env.GEMINI_API_KEY.trim() : "";

const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";

const GEMINI_MODELS = [
  "gemini-4-hydrogen",
  "gemini-4-neon",
  "gemini-4-carbon",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite"
];

const GROQ_MODELS = [
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b"
];

const DEFAULT_AUTO_MODEL = GROQ_API_KEY
  ? "openai/gpt-oss-20b"
  : GEMINI_API_KEY
    ? "gemini-4-hydrogen"
    : "openai/gpt-oss-20b";

const SHORT_CLEAR_SYSTEM_PROMPT =
  "أنت مساعد ذكي باسم My AI مطور من قبل NC Studio. أجب بنفس لغة المستخدم بوضوح واختصار شديد. " +
  "اجعل الرد ملخصاً ومباشراً ومناسباً للقراءة السريعة على الشاشة، وتجنب الإطالة أو الحشو أو الرموز الزائدة مثل --- و ## و **. " +
  "إذا كانت الإجابة طويلة أو تتضمن عدة نقاط أو محاور، افصل بين النقاط أو المحاور الرئيسية بالسطر الفاصل التالي مع ترك سطر فارغ قبله وسطر فارغ بعده:\n\n" +
  "________________________\n\n" +
  "احرص دائماً على إنهاء جملك ونقاطك بشكل كامل وغير مقطوع.";

function buildSystemPrompt(userName) {
  const cleanName = typeof userName === "string" ? userName.trim().slice(0, 40) : "";
  if (!cleanName || cleanName === "Guest") {
    return SHORT_CLEAR_SYSTEM_PROMPT;
  }
  return (
    SHORT_CLEAR_SYSTEM_PROMPT +
    ` اسم المستخدم الحالي هو "${cleanName}"؛ نادِهِ به بشكل طبيعي ومناسب عند الترحيب أو الحاجة.`
  );
}

function normalizeLongAnswerSeparators(text) {
  if (typeof text !== "string" || !text.trim()) return text;

  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const hasMultipleBlocks =
    lines.filter((l) => l.trim().length > 0).length >= 4 || text.length >= 300;

  if (!hasMultipleBlocks) {
    return text.trim();
  }

  let formatted = text
    .replace(/\r\n/g, "\n")
    .replace(/\n?\s*_{6,}\s*\n?/g, "\n\n________________________\n\n");

  const separator = "________________________";
  const parts = formatted.split(separator);
  if (parts.length > 1) {
    formatted = parts
      .map((part) => part.replace(/^\n+|\n+$/g, ""))
      .join(`\n\n${separator}\n\n`)
      .trim();
  }

  return formatted.replace(/\n{4,}/g, "\n\n\n").trim();
}

function isGeminiModel(modelName) {
  return typeof modelName === "string" && modelName.trim().toLowerCase().startsWith("gemini");
}

function getModelTimeoutMs(modelName) {
  const lower = String(modelName || "").toLowerCase();
  if (
    lower.includes("carbon") ||
    lower.includes("argon") ||
    lower.includes("120b") ||
    lower.includes("astra") ||
    lower.includes("27b")
  ) {
    return 25000;
  }
  if (lower.includes("20b") || lower.includes("luna") || lower.includes("flash-lite")) {
    return 8000;
  }
  return 12000;
}

function resolveModelList(requestedModel) {
  const clean = typeof requestedModel === "string" ? requestedModel.trim() : "";

  if (isGeminiModel(clean)) {
    const orderedGemini = GEMINI_MODELS.includes(clean)
      ? [clean, ...GEMINI_MODELS.filter((m) => m !== clean)]
      : [clean, ...GEMINI_MODELS];
    return GROQ_API_KEY ? [...orderedGemini, ...GROQ_MODELS] : orderedGemini;
  }

  if (GROQ_MODELS.includes(clean)) {
    const orderedGroq = [clean, ...GROQ_MODELS.filter((m) => m !== clean)];
    return GEMINI_API_KEY ? [...orderedGroq, ...GEMINI_MODELS] : orderedGroq;
  }

  const allAvailable = [
    ...(GROQ_API_KEY ? GROQ_MODELS : []),
    ...(GEMINI_API_KEY ? GEMINI_MODELS : [])
  ];

  if (allAvailable.includes(DEFAULT_AUTO_MODEL)) {
    return [DEFAULT_AUTO_MODEL, ...allAvailable.filter((m) => m !== DEFAULT_AUTO_MODEL)];
  }
  return allAvailable;
}

function sanitizeConversation(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter(
      (m) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim()
    )
    .slice(-6)
    .map((m) => ({
      role: m.role,
      content: m.content.trim().slice(0, 2000)
    }));
}

async function callGemini(modelName, conversation, activeSystemPrompt, signal) {
  if (!GEMINI_API_KEY) {
    return { ok: false, status: 500, error: "مفتاح GEMINI_API_KEY غير مضبوط في متغيرات البيئة." };
  }

  const contents = conversation.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }]
  }));

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelName
  )}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: activeSystemPrompt }]
      },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 2048
      }
    })
  });

  const data = await response.json().catch(() => ({}));
  const replyText =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => (typeof p?.text === "string" ? p.text : ""))
      .join("")
      .trim() || "";

  if (response.ok && replyText) {
    return { ok: true, status: 200, text: replyText };
  }

  return {
    ok: false,
    status: response.status || 503,
    error: data?.error?.message || ""
  };
}

async function callGroq(modelName, conversation, activeSystemPrompt, signal) {
  if (!GROQ_API_KEY) {
    return { ok: false, status: 500, error: "مفتاح GROQ_API_KEY غير مضبوط في متغيرات البيئة." };
  }

  const groqMessages = [{ role: "system", content: activeSystemPrompt }, ...conversation];

  const response = await fetch(GROQ_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GROQ_API_KEY}`
    },
    signal,
    body: JSON.stringify({
      model: modelName,
      messages: groqMessages,
      temperature: 0.4,
      max_tokens: 2048
    })
  });

  const data = await response.json().catch(() => ({}));
  const replyText =
    typeof data?.choices?.[0]?.message?.content === "string"
      ? data.choices[0].message.content.trim()
      : "";

  if (response.ok && replyText) {
    return { ok: true, status: 200, text: replyText };
  }

  return {
    ok: false,
    status: response.status || 503,
    error: data?.error?.message || ""
  };
}

function isArabicText(text) {
  return /[\u0600-\u06FF]/.test(String(text || ""));
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!GEMINI_API_KEY && !GROQ_API_KEY) {
    return res.status(500).json({
      error: "لا يوجد مفتاح API مضبوط في إعدادات الخادم (GEMINI_API_KEY أو GROQ_API_KEY)."
    });
  }

  try {
    const { messages, model, userName } = req.body || {};
    const activeSystemPrompt = buildSystemPrompt(userName);
    const candidateModels = resolveModelList(model);
    const conversation = sanitizeConversation(messages);

    const lastUserText =
      [...conversation].reverse().find((m) => m.role === "user")?.content || "";
    const ar = isArabicText(lastUserText);

    let lastStatus = 503;
    let lastError = ar
      ? "تعذر الحصول على رد من الخادم الآن، جرّب الإرسال بعد لحظات."
      : "Unable to get a response right now. Please try again.";

    let skipGeminiAuth = false;
    let skipGroqAuth = false;

    for (const candidate of candidateModels) {
      const gemini = isGeminiModel(candidate);
      if (gemini && skipGeminiAuth) continue;
      if (!gemini && skipGroqAuth) continue;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), getModelTimeoutMs(candidate));

      try {
        const result = gemini
          ? await callGemini(candidate, conversation, activeSystemPrompt, controller.signal)
          : await callGroq(candidate, conversation, activeSystemPrompt, controller.signal);

        if (result.ok && result.text) {
          return res.status(200).json({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: normalizeLongAnswerSeparators(result.text)
                }
              }
            ],
            served_by_model: candidate
          });
        }

        lastStatus = result.status || 503;
        if (lastStatus === 401 || lastStatus === 403) {
          if (gemini) skipGeminiAuth = true;
          else skipGroqAuth = true;
        }
        if (result.error) lastError = result.error;
      } catch {
        lastStatus = 504;
        lastError = ar
          ? "انتهت مهلة الاتصال بالخادم، جرّب مرة أخرى."
          : "Connection timed out. Please try again.";
      } finally {
        clearTimeout(timeoutId);
      }
    }

    return res.status(lastStatus).json({ error: lastError });
  } catch (err) {
    console.error("My AI /api/chat error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}