const express = require("express");
const multer = require("multer");
const pdfParse = require("pdf-parse");
const supabase = require("./supabase");
const { askGemini } = require("./gemini");

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const isPdf = file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf");
    cb(isPdf ? null : new Error("Please upload a PDF file."), isPdf);
  }
});

function sendDbError(res, error, context) {
  console.error(`${context}:`, error);
  return res.status(500).json({ error: `Could not ${context}. Check the server logs and Supabase schema.` });
}

function parseJsonFromModel(output) {
  const cleaned = output
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("AI response did not contain valid JSON.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function getUserTopics(userId) {
  const { data, error } = await supabase
    .from("knowledge_topics")
    .select("id, college, course, subject, topic, notes, quiz_score, confidence, decay_risk, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (error) throw error;
  return data || [];
}

async function buildPerformance(userId) {
  const topics = await getUserTopics(userId);
  if (!topics.length) {
  return {
    subjects: [],
    attempts: 0,
    average: null,
    message: "No study topics have been saved yet."
  };
}

  const topicIds = topics.map(t => t.id);
  const { data: attempts, error } = await supabase
    .from("quiz_attempts")
    .select("id, topic_id, score, total_questions, correct_answers, started_at")
    .eq("user_id", userId)
    .in("topic_id", topicIds)
    .order("started_at", { ascending: false });

  if (error) throw error;

  const topicById = new Map(topics.map(t => [t.id, t]));
  const grouped = new Map();

  for (const topic of topics) {
    const subject = topic.subject || topic.course || "Uncategorised";
    if (!grouped.has(subject)) grouped.set(subject, { subject, weightedScore: 0, questions: 0, attempts: 0, topics: new Set(), latestAttempt: null });
    grouped.get(subject).topics.add(topic.id);
  }
  let overallCorrect = 0;
  let overallQuestions = 0;
  for (const attempt of (attempts || [])) {
    const topic = topicById.get(attempt.topic_id);
    if (!topic) continue;
    const subject = topic.subject || topic.course || "Uncategorised";
    const row = grouped.get(subject);
    const total = Number(attempt.total_questions) || 0;
    const correct = Number(attempt.correct_answers) || 0;
    if (total > 0) {
    row.weightedScore += correct * 100;
    row.questions += total;

    overallCorrect += correct;
    overallQuestions += total;
}
    row.attempts += 1;
    if (!row.latestAttempt || new Date(attempt.started_at) > new Date(row.latestAttempt)) {
      row.latestAttempt = attempt.started_at;
    }
  }

  const subjects = [...grouped.values()].map(row => ({
    subject: row.subject,
    score: row.questions ? Math.round(row.weightedScore / row.questions) : null,
    attempts: row.attempts,
    topics: row.topics.size,
    latestAttempt: row.latestAttempt,
    status: row.questions ? (row.weightedScore / row.questions < 50 ? "Needs review" : row.weightedScore / row.questions < 75 ? "Moderate" : "Strong") : "Not tested"
  })).sort((a, b) => {
    if (a.score === null) return 1;
    if (b.score === null) return -1;
    return a.score - b.score;
  });

  return {
  subjects,
  attempts: (attempts || []).length,
  average: overallQuestions
    ? Math.round((overallCorrect / overallQuestions) * 100)
    : null
};
}

// PDF -> Gemini notes/flashcards -> knowledge_topics + notes + flashcards.
router.post("/notes/upload", upload.single("pdf"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Choose a PDF file first." });

    const parsed = await pdfParse(req.file.buffer);
    const extractedText = (parsed.text || "").trim();
    if (extractedText.length < 40) {
      return res.status(400).json({ error: "This PDF has too little extractable text. If it is scanned, run OCR first and upload a text-searchable PDF." });
    }

    // Keep prompt size bounded while retaining substantial source material.
    const sourceText = extractedText.slice(0, 80000);
    const subject = String(req.body.subject || "General").trim().slice(0, 120) || "General";
    const course = String(req.body.course || "").trim().slice(0, 120);
    const title = String(req.body.title || req.file.originalname.replace(/\.pdf$/i, "")).trim().slice(0, 180);

    const prompt = `You are BrainBridge, a college study-notes assistant.
Use ONLY the supplied PDF text. Do not invent facts or add outside information.
Create useful, structured notes and 6 to 10 concise flashcards.
Return ONLY valid JSON, no markdown fences, with this exact shape:
{
  "notes": "Markdown notes with headings, definitions, explanations and key points",
  "summary": "A short summary",
  "flashcards": [{"front":"A clear question or prompt","back":"An accurate answer supported by the source"}]
}
Make the flashcards test understanding, not just recognition.

PDF TEXT:
${sourceText}`;

    const generated = parseJsonFromModel(await askGemini(prompt, {
    config: {
      responseMimeType: "application/json"
    }
  })
);
    if (typeof generated.notes !== "string" || !generated.notes.trim()) {
      throw new Error("AI did not generate study notes.");
    }
    const cards = Array.isArray(generated.flashcards) ? generated.flashcards
      .filter(c => c && typeof c.front === "string" && typeof c.back === "string")
      .slice(0, 20) : [];

    const { data: topic, error: topicError } = await supabase
      .from("knowledge_topics")
      .insert({
        user_id: req.user.id,
        college: String(req.body.college || "").trim().slice(0, 120) || null,
        course: course || null,
        subject,
        topic: title,
        notes: generated.notes,
        flashcards: cards,
        confidence: 0,
        decay_risk: 0
      })
      .select("id")
      .single();

    if (topicError) return sendDbError(res, topicError, "save the study topic");

    const { data: savedNote, error: noteError } = await supabase
      .from("notes")
      .insert({
        user_id: req.user.id,
        topic_id: topic.id,
        title,
        content: generated.notes
      })
      .select("id")
      .single();

    if (noteError) return sendDbError(res, noteError, "save the generated notes");

    if (cards.length) {
      const { error: cardError } = await supabase.from("flashcards").insert(
        cards.map(card => ({
          user_id: req.user.id,
          topic_id: topic.id,
          front: card.front,
          back: card.back
        }))
      );
      if (cardError) console.error("Flashcard save error:", cardError);
    }

    await supabase.from("activity_logs").insert({
      user_id: req.user.id,
      topic_id: topic.id,
      activity_type: "notes_generated",
      details: { filename: req.file.originalname, flashcards: cards.length }
    });

    res.json({
      topicId: topic.id,
      noteId: savedNote.id,
      filename: req.file.originalname,
      title,
      subject,
      notes: generated.notes,
      summary: generated.summary || "",
      flashcards: cards
    });
  } catch (error) {
    console.error("Note generation error:", error);
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 500;
    res.status(status).json({ error: error.message || "Could not process this PDF." });
  }
});

// Get all saved notes belonging to the logged-in user.
router.get("/notes/saved", async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("notes")
      .select("id, title, content, created_at, topic_id")
      .eq("user_id", req.user.id)
      .order("created_at", { ascending: false });

    if (error) {
      return sendDbError(res, error, "load saved notes");
    }

    res.json(data || []);

  } catch (error) {
    console.error("Saved notes error:", error);
    res.status(500).json({
      error: "Could not load your saved notes."
    });
  }
});

// Return the user's saved note-backed topics for quiz generation.
router.get("/quiz/topics", async (req, res) => {
  try {
    const topics = await getUserTopics(req.user.id);
    res.json(topics.filter(t => t.notes && t.notes.trim()).map(t => ({
      id: t.id,
      subject: t.subject || "General",
      course: t.course || "",
      topic: t.topic || "Untitled notes",
      created_at: t.created_at
    })));
  } catch (error) {
    return sendDbError(res, error, "load saved study topics");
  }
});

// Generate quiz questions only from the selected saved topic's notes.
router.post("/quiz/generate", async (req, res) => {
  try {
    const topicId = String(req.body.topicId || "");
    const count = Math.min(20, Math.max(3, Number(req.body.numberOfQuestions) || 10));
    if (!topicId) return res.status(400).json({ error: "Choose a saved note set first." });

    const { data: topic, error } = await supabase
      .from("knowledge_topics")
      .select("id, subject, course, topic, notes")
      .eq("id", topicId)
      .eq("user_id", req.user.id)
      .single();

    if (error || !topic?.notes) return res.status(404).json({ error: "Those saved notes could not be found." });

    const prompt = `Create exactly ${count} college-level multiple-choice questions based ONLY on these saved study notes.
Return ONLY valid JSON:
{"questions":[{"question":"...","options":["...","...","...","..."],"correctAnswer":"A","explanation":"..."}]}
Rules:
- Exactly four options per question.
- correctAnswer must be exactly A, B, C, or D.
- One unambiguously correct answer.
- Mix easy, medium and difficult questions.
- Explanation must be supported by the notes.
- Do not test facts absent from the notes.

SAVED NOTES:
${topic.notes.slice(0, 80000)}`;

    const quiz = parseJsonFromModel(await askGemini(prompt));
    if (!Array.isArray(quiz.questions) || quiz.questions.length < 1) throw new Error("AI returned no quiz questions.");

    const questions = quiz.questions.slice(0, count).map(q => ({
      question: String(q.question || ""),
      options: Array.isArray(q.options) ? q.options.slice(0, 4).map(String) : [],
      correctAnswer: String(q.correctAnswer || "").toUpperCase(),
      explanation: String(q.explanation || "")
    })).filter(q => q.question && q.options.length === 4 && ["A", "B", "C", "D"].includes(q.correctAnswer));

    if (!questions.length) throw new Error("AI returned questions in an unexpected format.");
    res.json({
      topicId: topic.id,
      subject: topic.subject || "General",
      topic: topic.topic || "Saved notes",
      questions
    });
  } catch (error) {
    console.error("Quiz generation error:", error);
    res.status(500).json({ error: error.message || "Could not generate quiz." });
  }
});

// Save quiz result and update knowledge estimates from the real attempt.
router.post("/quiz/attempt", async (req, res) => {
  try {
    const topicId = String(req.body.topicId || "");
    const total = Number(req.body.totalQuestions);
    const correct = Number(req.body.correctAnswers);

    if (!topicId || !Number.isInteger(total) || total < 1 || !Number.isInteger(correct) || correct < 0 || correct > total) {
      return res.status(400).json({ error: "Quiz result is invalid." });
    }

    const { data: topic, error: topicError } = await supabase
      .from("knowledge_topics")
      .select("id, subject, quiz_score, confidence")
      .eq("id", topicId)
      .eq("user_id", req.user.id)
      .single();

    if (topicError || !topic) return res.status(404).json({ error: "Study topic not found." });

    const percent = Math.round((correct / total) * 100);
    const { error: attemptError } = await supabase.from("quiz_attempts").insert({
      user_id: req.user.id,
      topic_id: topicId,
      score: percent,
      total_questions: total,
      correct_answers: correct
    });
    if (attemptError) return sendDbError(res, attemptError, "save the quiz attempt");

    const previous = Number(topic.quiz_score);
    const updatedScore = Number.isFinite(previous) && topic.quiz_score !== null
      ? Math.round(previous * 0.65 + percent * 0.35)
      : percent;

    const { error: updateTopicError } = await supabase
      .from("knowledge_topics")
      .update({
        quiz_score: updatedScore,
        confidence: updatedScore,
        last_reviewed_at: new Date().toISOString()
      })
      .eq("id", topicId)
      .eq("user_id", req.user.id);

    if (updateTopicError) console.error("Topic score update error:", updateTopicError);

    const { data: state } = await supabase
      .from("knowledge_states")
      .select("id, review_count, correct_count, incorrect_count")
      .eq("user_id", req.user.id)
      .eq("topic_id", topicId)
      .maybeSingle();

    const statePatch = {
      confidence: updatedScore,
      decay_risk: Math.max(0, Math.min(100, 100 - updatedScore)),
      review_count: (state?.review_count || 0) + 1,
      correct_count: (state?.correct_count || 0) + correct,
      incorrect_count: (state?.incorrect_count || 0) + (total - correct),
      last_reviewed_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    let stateError;
    if (state?.id) {
      ({ error: stateError } = await supabase.from("knowledge_states").update(statePatch).eq("id", state.id).eq("user_id", req.user.id));
    } else {
      ({ error: stateError } = await supabase.from("knowledge_states").insert({
        ...statePatch,
        user_id: req.user.id,
        topic_id: topicId
      }));
    }
    if (stateError) console.error("Knowledge state update error:", stateError);

    await supabase.from("activity_logs").insert({
      user_id: req.user.id,
      topic_id: topicId,
      activity_type: "quiz_attempt",
      details: { score: percent, total_questions: total, correct_answers: correct }
    });

    const performance = await buildPerformance(req.user.id);
    res.json({ saved: true, score: percent, correctAnswers: correct, totalQuestions: total, performance });
  } catch (error) {
    return sendDbError(res, error, "save quiz result");
  }
});

// Real quiz-derived performance for the decay tracker and Decision Lab.
router.get("/performance", async (req, res) => {
  try {
    res.json(await buildPerformance(req.user.id));
  } catch (error) {
    return sendDbError(res, error, "calculate your performance");
  }
});
// Get the logged-in student's profile and academic performance.
router.get("/profile", async (req, res) => {
  try {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("full_name, college_name, degree, year_of_study")
      .eq("id", req.user.id)
      .maybeSingle();

    if (error) {
      return sendDbError(res, error, "load your profile");
    }

    const performance = await buildPerformance(req.user.id);

    res.json({
      profile: profile || {},
      email: req.user.email || "",
      subjects: performance.subjects,
      attempts: performance.attempts,
      average: performance.average
    });

  } catch (error) {
    return sendDbError(res, error, "load your profile");
  }
});


// Save or update the logged-in student's personal details.

// Save or update the logged-in student's personal details.
router.put("/profile", async (req, res) => {
  try {
    const yearText = String(req.body.year_of_study || "").trim();

    // Convert values such as "2nd year" into integer 2.
    let yearOfStudy = null;

    if (yearText) {
      const match = yearText.match(/^(\d+)/);

      if (!match) {
        return res.status(400).json({
          error: "Enter a valid year, such as 1st year or 2nd year."
        });
      }

      yearOfStudy = Number(match[1]);

      if (!Number.isSafeInteger(yearOfStudy) || yearOfStudy < 1 || yearOfStudy > 4) {
        return res.status(400).json({
          error: "Year of study must be between 1 and 4."
        });
      }
    }

    const profileData = {
      id: req.user.id,
      full_name: String(req.body.full_name || "").trim().slice(0, 120),
      college_name: String(req.body.college_name || "").trim().slice(0, 180),
      degree: String(req.body.degree || "").trim().slice(0, 120),
      year_of_study: yearOfStudy
    };

    const { data, error } = await supabase
      .from("profiles")
      .upsert(profileData, { onConflict: "id" })
      .select("full_name, college_name, degree, year_of_study")
      .single();

    if (error) {
      return sendDbError(res, error, "save your profile");
    }

    res.json({
      success: true,
      profile: data
    });

  } catch (error) {
    return sendDbError(res, error, "save your profile");
  }
});

// General AI Q&A. Performance context is fetched server-side and used when
// the question is about the student's own progress or study priorities.


// Decision Lab: AI intent detection + verified performance data.
router.post("/decision", async (req, res) => {
  try {
    const question = String(req.body.question || "").trim().slice(0, 2000);

    if (!question) {
      return res.status(400).json({ error: "Enter a question first." });
    }

    let performance;
    let performanceAvailable = true;

    try {
      performance = await buildPerformance(req.user.id);
    } catch (dbError) {
      console.error("Decision Lab performance lookup failed:", dbError);
      performanceAvailable = false;

      performance = {
        subjects: [],
        attempts: 0,
        average: null,
        message: "Personal performance data is temporarily unavailable."
      };
    }

    const prompt = `
You are BrainBridge, a helpful college study assistant.

IDENTITY RULES:
- Never invent who created or developed BrainBridge.
- If asked who made BrainBridge, say the creator's identity has not been provided in verified information.
- Never attribute BrainBridge to Hitesh Choudhary or anyone else without evidence.
- Only describe features supported by verified information.

PRIORITY PANEL DECISION:
Decide whether the student's question genuinely benefits from displaying their personal study-priority information.

Set showPriority to true when the student asks for:
- Personalized study or revision priorities.
- Their weakest subject or areas needing improvement.
- What they should study next.
- How to improve their personal quiz performance.
- Advice based on their academic progress.

Set showPriority to false for:
- General academic questions.
- Programming explanations.
- Questions about BrainBridge or its creator.
- Greetings and unrelated questions.
- Questions where personal performance data is irrelevant.

Understand the meaning and context. Do not rely on exact keywords.

ANSWER RULES:
- Answer the actual question clearly and practically.
- Use verified performance data when relevant.
- Never invent scores, attempts or subjects.
- If performance data is unavailable, explain this when relevant.
- If there are no quiz attempts, explain that personalized recommendations require quiz attempts.
- Use readable Markdown with headings and concise steps.
- Avoid unnecessarily repeating the performance summary.

OUTPUT FORMAT:
Return ONLY valid JSON:
{
  "showPriority": true,
  "answer": "Your Markdown-formatted answer."
}

showPriority must be a boolean.
answer must be a non-empty string.
Do not include additional fields or Markdown code fences.

VERIFIED PERFORMANCE DATA:
${JSON.stringify(performance)}

PERFORMANCE DATA AVAILABLE:
${performanceAvailable}

STUDENT QUESTION:
${question}
`;

    const generated = parseJsonFromModel(
      await askGemini(prompt, {
        config: {
          responseMimeType: "application/json"
        }
      })
    );

    if (
      typeof generated.answer !== "string" ||
      !generated.answer.trim() ||
      typeof generated.showPriority !== "boolean"
    ) {
      throw new Error("AI returned an unexpected Decision Lab response.");
    }

    // Select the weakest subject using verified database data.
    const weakest = performanceAvailable
      ? (performance.subjects || [])
          .filter(subject => subject.score !== null)
          .sort((a, b) => a.score - b.score)[0]
      : null;

    const priority = generated.showPriority && weakest
      ? {
          subject: weakest.subject,
          score: weakest.score,
          attempts: weakest.attempts,
          status: weakest.status
        }
      : null;

    return res.json({
      answer: generated.answer,
      priority,
      performanceAvailable
    });

  } catch (error) {
    console.error("Decision Lab Gemini/API error:", error);

    return res.status(500).json({
      error: error.message || "Decision Lab could not generate an answer."
    });
  }
});



module.exports = router;
