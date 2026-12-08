const SUPABASE_URL = "https://zqearsimktwbouhlwwlu.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_tr7njbuh8Me_2bEpMxrcFw_qKETzbZu";

if (!window.supabase) {
  throw new Error("Supabase SDK did not load. Check your internet connection.");
}

const supabaseClient = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY
);

let accessToken = null;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];


function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function route() {
  const id = location.hash.slice(1) || "home";

  document.querySelectorAll(".page").forEach(page => {
    page.classList.toggle("active", page.id === id);
  });

  if (id === "quiz") loadSavedTopics();
  if (id === "decay") loadPerformance();
  if (id === "profile") loadProfile();
} 
window.addEventListener("hashchange", route);
route();
// Preserve the existing four-card coverflow.
let index = 0;
const slides = $$(".slide");
let dots = $$(".dots button");
function draw() {
  slides.forEach((slide, i) => {
    const position = (i - index + slides.length) % slides.length;
    slide.className = "slide " + (position === 0 ? "active" : position === 1 ? "right" : position === 3 ? "left" : "farright");
  });
  dots.forEach((dot, i) => dot.classList.toggle("active", i === index));
}
if ($("#prev") && $("#next")) {
  $("#prev").onclick = () => { index = (index + slides.length - 1) % slides.length; draw(); };
  $("#next").onclick = () => { index = (index + 1) % slides.length; draw(); };
  if (!dots.length && $("#dots")) {
    for (let i = 0; i < slides.length; i++) {
      const button = document.createElement("button");
      button.type = "button";
      button.addEventListener("click", () => { index = i; draw(); });
      $("#dots").append(button);
      dots.push(button);
    }
  }
  draw();
}


async function refreshSession() {
  if (!supabaseClient) throw new Error("Supabase browser client has not been initialized.");
  const { data, error } = await supabaseClient.auth.getSession();
  if (error) throw error;
  accessToken = data.session?.access_token || null;
  return accessToken;
}

async function api(url, options = {}) {
  if (!accessToken) await refreshSession();
  if (!accessToken) {
    throw new Error("You are not signed in. Please sign in with your BrainBridge account and try again.");
  }
  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${accessToken}`);
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    accessToken = null;
    throw new Error(data.error || "Your session expired. Please sign in again.");
  }
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data;
}

if (supabaseClient) {
  supabaseClient.auth.onAuthStateChange((_event, session) => {
    accessToken = session?.access_token || null;
  });
  refreshSession().catch(error => console.warn("Session check:", error.message));
}

function showError(target, message) {
  if (target) target.textContent = message;
}

// Notes Maker

// Notes Maker: select first, upload only when the button is clicked.
const drop = $("#drop");
const pdfInput = $("#pdf");
const uploadBtn = $("#uploadBtn");
const uploadStatus = $("#upload-status");
const selectedFileLabel = $("#selected-file");

let selectedPdf = null;

function selectPdf(file) {
  if (!file) return;

  const isPdf =
    file.type === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf");

  if (!isPdf) {
    selectedPdf = null;
    if (selectedFileLabel) selectedFileLabel.textContent = "Please select a PDF file.";
    if (uploadStatus) uploadStatus.textContent = "Only PDF files are supported.";
    return;
  }

  if (file.size > 15 * 1024 * 1024) {
    selectedPdf = null;
    if (selectedFileLabel) selectedFileLabel.textContent = "File is too large.";
    if (uploadStatus) uploadStatus.textContent = "Maximum PDF size is 15 MB.";
    return;
  }

  selectedPdf = file;

  if (selectedFileLabel) {
    selectedFileLabel.textContent =
      `Selected: ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`;
  }

  if (uploadStatus) uploadStatus.textContent = "PDF ready. Click Upload & Generate Notes.";
  if (uploadBtn) uploadBtn.disabled = false;
}

if (drop && pdfInput) {
  drop.addEventListener("dragover", event => {
    event.preventDefault();
    drop.style.borderColor = "#19ff91";
  });

  drop.addEventListener("dragleave", () => {
    drop.style.borderColor = "";
  });

  drop.addEventListener("drop", event => {
    event.preventDefault();
    drop.style.borderColor = "";
    const file = event.dataTransfer?.files?.[0];
    selectPdf(file);
  });

  pdfInput.addEventListener("change", event => {
    selectPdf(event.target.files?.[0]);
  });
}

if (uploadBtn) {
  uploadBtn.disabled = true;

  uploadBtn.addEventListener("click", async () => {
    if (!selectedPdf) {
      if (uploadStatus) uploadStatus.textContent = "Please select a PDF first.";
      return;
    }

    const form = new FormData();
    form.append("pdf", selectedPdf);
    form.append("subject", $("#note-subject")?.value || "General");
    form.append("course", $("#note-course")?.value || "");
    form.append("title", $("#note-title")?.value || "");

    if (uploadStatus) {
      uploadStatus.textContent = "Uploading PDF and generating simplified notes with Gemini…";
    }

    if ($("#output")) $("#output").innerHTML = "";
    uploadBtn.disabled = true;

    try {
      const data = await api("/api/notes/upload", {
        method: "POST",
        body: form
      });

      const cards = Array.isArray(data.flashcards) ? data.flashcards : [];

      if (uploadStatus) {
        uploadStatus.textContent =
          `Notes saved successfully · ${cards.length} flashcards generated.`;
      }

      if ($("#output")) {
        $("#output").innerHTML = `
          <h2>${escapeHtml(data.title)}</h2>
          <p><b>Subject:</b> ${escapeHtml(data.subject)}</p>
          <h3>Quick summary</h3>
          <p>${escapeHtml(data.summary || "Summary not provided.")}</p>
  
          <h3>Flashcards</h3>
          ${cards.map(card => `
            <article class="flashcard">
              <p><b>${escapeHtml(card.front)}</b></p>
              <p>${escapeHtml(card.back)}</p>
            </article>
          `).join("")}
          <p>
            <a href="#quiz" class="notes-quiz-link">
              <span>✦</span>
              Test your knowledge
              <span class="notes-quiz-arrow">→</span>
            </a>
          </p>
        `;
      }

      selectedPdf = null;
      pdfInput.value = "";
      if (selectedFileLabel) selectedFileLabel.textContent = "No PDF selected.";

    } catch (error) {
      if (uploadStatus) uploadStatus.textContent = `Upload failed: ${error.message}`;
    } finally {
      uploadBtn.disabled = !selectedPdf;
    }
  });
}
// Saved Notes: load and display previously generated notes.
const loadSavedNotesBtn = $("#loadSavedNotes");
const savedNotesList = $("#savedNotesList");
const savedNoteContent = $("#savedNoteContent");

if (loadSavedNotesBtn) {
  loadSavedNotesBtn.addEventListener("click", async () => {
    loadSavedNotesBtn.disabled = true;
    savedNotesList.textContent = "Loading your saved notes...";
    savedNoteContent.innerHTML = "";

    try {
      const notes = await api("/api/notes/saved");

      if (!notes.length) {
        savedNotesList.textContent =
          "No saved notes yet. Generate notes from a PDF first.";
        return;
      }

      savedNotesList.innerHTML = notes.map(note => `
        <button
          type="button"
          class="saved-note-item"
          data-note-id="${escapeHtml(note.id)}">
          ${escapeHtml(note.title || "Untitled note")}
          · ${new Date(note.created_at).toLocaleDateString()}
        </button>
      `).join("");

      savedNotesList.querySelectorAll("[data-note-id]").forEach(button => {
        button.addEventListener("click", () => {
          const note = notes.find(
            item => item.id === button.dataset.noteId
          );

          if (!note) return;


          savedNoteContent.innerHTML = `
            <article class="saved-note-reader">

              <div class="saved-note-reader-header">
                <span class="quiz-eyebrow">BRAINBRIDGE / STUDY NOTES</span>
                <h2>${escapeHtml(note.title || "Untitled note")}</h2>
                <p>Saved study material</p>
              </div>

              <div class="saved-note-body">
                ${DOMPurify.sanitize(marked.parse(note.content || ""))}
              </div>

            </article>
          `;

        });
      });

    } catch (error) {
      savedNotesList.textContent = error.message;
    } finally {
      loadSavedNotesBtn.disabled = false;
    }
  });
}
// Quiz: topic choices come from the authenticated user's saved knowledge_topics.
let currentQuiz = null;
async function loadSavedTopics() {
  const container = $("#subjects");
  if (!container || container.dataset.loaded === "yes") return;
  container.textContent = "Loading your saved notes…";
  try {
    const topics = await api("/api/quiz/topics");
    container.dataset.loaded = "yes";
    if (!topics.length) {
      container.innerHTML = '<p>No saved notes yet. Upload a PDF in Note Maker first; your notes will appear here.</p>';
      return;
    }
    container.innerHTML = topics.map(topic => `
      <button type="button" class="subject" data-topic-id="${escapeHtml(topic.id)}">
        ${escapeHtml(topic.subject)} · ${escapeHtml(topic.topic)}
        <small>${escapeHtml(topic.course || "SAVED NOTES")} · GENERATE QUIZ →</small>
      </button>`).join("");
    $$(".subject[data-topic-id]").forEach(button => {
      button.addEventListener("click", () => generateQuiz(button.dataset.topicId));
    });
  } catch (error) {
    container.textContent = error.message;
    container.dataset.loaded = "";
  }
}

async function generateQuiz(topicId) {
  const box = $("#quizbox");
  box.textContent = "Generating questions from your saved notes…";
  currentQuiz = null;
  try {
    const quiz = await api("/api/quiz/generate", {
      method: "POST",
      body: JSON.stringify({ topicId, numberOfQuestions: 10 })
    });

    currentQuiz = quiz;

    box.innerHTML = `
      <div class="quiz-shell">

        <div class="quiz-header">
          <div>
            <span class="quiz-eyebrow">BRAINBRIDGE / ACTIVE RECALL</span>
            <h2>${escapeHtml(quiz.subject)}</h2>
            <p>${escapeHtml(quiz.topic)}</p>
          </div>

          <div class="quiz-count">
            <strong>${quiz.questions.length}</strong>
            <span>QUESTIONS</span>
          </div>
        </div>

        <form id="quiz-form">

          <div class="quiz-instructions">
            Select one answer for each question.
          </div>

          ${quiz.questions.map((q, i) => `
            <div class="quiz-question">

              <div class="quiz-question-heading">
                <span class="quiz-number">
                  ${String(i + 1).padStart(2, "0")}
                </span>

                <span class="quiz-question-text">
                  ${escapeHtml(q.question)}
                </span>
              </div>

              <div class="quiz-options">
                ${q.options.map((option, j) => `
                  <label class="quiz-option">
                    <input
                      type="radio"
                      name="question-${i}"
                      value="${"ABCD"[j]}"
                      required
                    >

                    <span class="option-letter">
                      ${"ABCD"[j]}
                    </span>

                    <span class="option-text">
                      ${escapeHtml(option)}
                    </span>
                  </label>
                `).join("")}
              </div>

            </div>
          `).join("")}

          <div class="quiz-submit-area">
            <p>Review your selections before submitting.</p>
            <button type="submit">SUBMIT QUIZ →</button>
          </div>

        </form>
      </div>
    `;

    $("#quiz-form").addEventListener("submit", submitQuiz);

  } catch (error) {
    box.textContent = error.message;
  }
}

async function submitQuiz(event) {
  event.preventDefault();
  if (!currentQuiz) return;
  const answers = currentQuiz.questions.map((question, i) => {
    const selected = $(`input[name="question-${i}"]:checked`);
    return selected ? selected.value : "";
  });
  if (answers.some(answer => !answer)) return alert("Please answer every question before submitting.");

  const correctAnswers = currentQuiz.questions.reduce((total, question, i) =>
    total + (answers[i] === question.correctAnswer ? 1 : 0), 0);


  const box = $("#quizbox");

  const percent = Math.round(
    correctAnswers / currentQuiz.questions.length * 100
  );

  const explanations = currentQuiz.questions.map((question, i) => {
    const selectedAnswer = answers[i];
    const correctAnswer = question.correctAnswer;
    const isCorrect = selectedAnswer === correctAnswer;

    const selectedText =
      question.options["ABCD".indexOf(selectedAnswer)] || "Unknown";

    const correctText =
      question.options["ABCD".indexOf(correctAnswer)] || "Unknown";

    return `
      <article class="quiz-review ${isCorrect ? "review-correct" : "review-incorrect"}">

        <div class="review-heading">
          <span class="review-number">QUESTION ${String(i + 1).padStart(2, "0")}</span>
          <span class="review-status">
            ${isCorrect ? "✓ CORRECT" : "✕ INCORRECT"}
          </span>
        </div>

        <h3>${escapeHtml(question.question)}</h3>

        <div class="review-answer">
          <span class="review-label">YOUR ANSWER</span>
          <p>
            <strong>${selectedAnswer}.</strong>
            ${escapeHtml(selectedText)}
          </p>
        </div>

        ${!isCorrect ? `
          <div class="review-answer correct-answer">
            <span class="review-label">CORRECT ANSWER</span>
            <p>
              <strong>${escapeHtml(correctAnswer)}.</strong>
              ${escapeHtml(correctText)}
            </p>
          </div>
        ` : ""}

        <div class="review-explanation">
          <span class="review-label">EXPLANATION</span>
          <p>${escapeHtml(question.explanation || "No explanation provided.")}</p>
        </div>

      </article>
    `;
  }).join("");

  try {
    const result = await api("/api/quiz/attempt", {
      method: "POST",
      body: JSON.stringify({
        topicId: currentQuiz.topicId,
        totalQuestions: currentQuiz.questions.length,
        correctAnswers
      })
    });
    
    box.innerHTML = `
      <div class="quiz-results">

        <div class="results-header">
          <span class="quiz-eyebrow">BRAINBRIDGE / QUIZ REPORT</span>
          <h2>Quiz completed<span>.</span></h2>
          <p>Your performance summary is ready.</p>
        </div>

        <div class="results-score-card">
          <div class="score-circle">
            <strong>${percent}%</strong>
            <span>YOUR SCORE</span>
          </div>

          <div class="score-details">
            <h3>${correctAnswers} out of ${currentQuiz.questions.length}</h3>
            <p>Questions answered correctly</p>

            <div class="score-track">
              <div class="score-fill" style="width: ${percent}%"></div>
            </div>

            <span>${percent}% overall accuracy</span>
          </div>
        </div>

        <div class="review-section-heading">
          <div>
            <span class="quiz-eyebrow">ANSWER BREAKDOWN</span>
            <h2>Review your answers</h2>
          </div>
          <span>${currentQuiz.questions.length} QUESTIONS</span>
        </div>

        <div class="quiz-review-list">
          ${explanations}
        </div>

        <div class="results-footer">
          <p>Your result has been saved to your performance tracker.</p>
          <a href="#decay">VIEW PERFORMANCE TRACKER →</a>
        </div>

      </div>
    `;

    currentQuiz = null;
    if ($("#subjects")) $("#subjects").dataset.loaded = "";

  } catch (error) {
    box.insertAdjacentHTML("beforeend", `<p>${escapeHtml(error.message)}</p>`);
  }
}

// Knowledge decay tracker: actual scores grouped by subject from quiz_attempts.
async function loadPerformance() {
  const chart = $("#chart");
  if (!chart || chart.dataset.loaded === "yes") return;
  chart.textContent = "Loading your quiz performance…";
  try {
    const data = await api("/api/performance");
    chart.dataset.loaded = "yes";
    if (!data.subjects.length) {
      chart.textContent = "No saved study topics yet. Upload notes to begin tracking.";
      $("#priority").textContent = "Upload notes and complete a quiz.";
      return;
    }
    const tested = data.subjects.filter(row => row.score !== null);
    chart.innerHTML = data.subjects.map(row => {
      const scoreText = row.score === null ? "Not tested" : `${row.score}%`;
      const width = row.score === null ? 0 : row.score;
      const fill = row.score === null ? "#555" : row.score < 50 ? "#ff987b" : row.score < 75 ? "#d6d75c" : "#19ff91";
      return `<div class="bar"><span>${escapeHtml(row.subject)}</span>
        <div class="track"><div class="fill" style="width:${width}%;background:${fill}"></div></div>
        <b>${scoreText}</b></div>`;
    }).join("");
    const weakest = tested[0];
    $("#priority").textContent = weakest ? `${weakest.subject} · ${weakest.score}%` : "Complete a quiz to establish your baseline.";
    $("#performance-meta").textContent = `${data.attempts} quiz attempts recorded across your saved topics.`;
  } catch (error) {
    chart.textContent = error.message;
    chart.dataset.loaded = "";
  }
}

// Decision Lab: server fetches verified quiz data; users can also ask general questions.
const askForm = $("#ask");
if (askForm) {
  askForm.addEventListener("submit", async event => {
    event.preventDefault();
    const question = $("#question").value.trim();
    if (!question) return;
    const answer = $("#answer");
    answer.textContent = "Thinking…";
    const button = askForm.querySelector("button");
    button.disabled = true;
    try {
      const data = await api("/api/decision", {
        method: "POST",
        body: JSON.stringify({ question })
      });

      const priority = data.priority;

      const priorityCard = priority
        ? `
          <div class="decision-priority">
            <div class="priority-top">
              <span class="priority-label">YOUR TOP PRIORITY</span>
              <span class="priority-status">${escapeHtml(priority.status)}</span>
            </div>

            <h2>${escapeHtml(priority.subject)}</h2>

            <div class="priority-score">
              ${escapeHtml(priority.score)}%
            </div>

            <p>
              Your weakest tested subject across
              ${escapeHtml(priority.attempts)} quiz attempts.
            </p>

            <div class="priority-bar">
              <div style="width: ${Math.max(0, Math.min(100, Number(priority.score)))}%"></div>
            </div>

            <div class="priority-action">
              <strong>Recommended action</strong>
              <p>
                Review your ${escapeHtml(priority.subject)} notes
                and attempt a targeted quiz to improve your understanding.
              </p>
            </div>
          </div>
        `
        : "";

      answer.innerHTML = `
        ${priorityCard}

        <div class="decision-response">
          ${DOMPurify.sanitize(
            marked.parse(data.answer || "No response received.")
          )}
        </div>
      `;
    } catch (error) {
      answer.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
} 
async function loadProfile() {
  const subjectsBox = $("#profile-subjects");
  if (!subjectsBox) return;

  subjectsBox.textContent = "Loading your profile...";

  try {
    const { data: sessionData, error } =
      await supabaseClient.auth.getSession();

    if (error) throw error;

    const session = sessionData.session;
    if (!session) {
      throw new Error("Please sign in to view your profile.");
    }

    const data = await api("/api/profile");

    const profile = data.profile || {};
    const subjects = data.subjects || [];

    $("#profile-name").textContent =
      profile.full_name || "Student";

    $("#profile-email").textContent = session.user.email || "";

    $("#profile-college").textContent =
      [profile.college_name, profile.degree, profile.year_of_study]
        .filter(Boolean).join(" · ");

    $("#profile-full-name").value = profile.full_name || "";
    $("#profile-college-input").value = profile.college_name || "";
    $("#profile-degree").value = profile.degree || "";
    $("#profile-year").value = profile.year_of_study || "";

    $("#profile-attempts").textContent = data.attempts ?? 0;

    $("#profile-average").textContent =
      data.average === null || data.average === undefined
        ? "—"
        : `${data.average}%`;

    if (!subjects.length) {
      subjectsBox.textContent =
        "No quiz marks yet. Complete a quiz to see your subject performance.";
    } else {
      subjectsBox.innerHTML = subjects.map(subject => {
        const score = Number(subject.score);
        const safeScore = Number.isFinite(score)
          ? Math.max(0, Math.min(100, score))
          : 0;

        return `
          <div class="profile-subject">
            <div class="profile-subject-heading">
              <span>${escapeHtml(subject.subject)}</span>
              <strong>${subject.score === null ? "Not tested" : `${safeScore}%`}</strong>
            </div>
            <div class="profile-track">
              <div class="profile-fill" style="width:${safeScore}%"></div>
            </div>
          </div>
        `;
      }).join("");
    }

  } catch (error) {
    subjectsBox.textContent = error.message;
  }
}

const profileForm = $("#profile-form");

if (profileForm) {
  profileForm.addEventListener("submit", async event => {
    event.preventDefault();

    const status = $("#profile-status");
    status.textContent = "Saving...";

    try {
      await api("/api/profile", {
        method: "PUT",
        body: JSON.stringify({
          full_name: $("#profile-full-name").value.trim(),
          college_name: $("#profile-college-input").value.trim(),
          degree: $("#profile-degree").value.trim(),
          year_of_study: $("#profile-year").value.trim()
        })
      });

      status.textContent = "Profile saved successfully!";
      await loadProfile();

    } catch (error) {
      status.textContent = `Could not save: ${error.message}`;
    }
  });
}

const signoutButton = $("#profile-signout");

if (signoutButton) {
  signoutButton.addEventListener("click", async () => {
    const { error } = await supabaseClient.auth.signOut();

    if (error) {
      alert(error.message);
      return;
    }

    accessToken = null;
    window.location.href = "/auth.html";
  });
}

document.addEventListener("keydown", event => {
  if ($("#home")?.classList.contains("active")) {
    if (event.key === "ArrowLeft") $("#prev")?.click();
    if (event.key === "ArrowRight") $("#next")?.click();
  }
});
