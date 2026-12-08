require("dotenv").config(); 
const { createClient } = require("@supabase/supabase-js");
const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const express = require("express");
const cors = require("cors");
const path = require("path");
const supabase = require("./supabase");
const aiRoutes = require("./airoutes");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "2mb" }));
const publicDir = path.join(__dirname, "..", "public");
app.use(express.static(publicDir, { index: false }));
app.get("/", (req, res) => {
  res.sendFile(path.join(publicDir, "auth.html"));
});

// Verify the Supabase access token for every API request.
// The service-role client is only used on the server; all user-owned rows
// are additionally filtered by the verified user's UUID in airoutes.js.
async function authenticateUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";

    if (!token) {
      return res.status(401).json({ error: "Please sign in to continue." });
    }

    const { data, error } = await supabaseAdmin.auth.getUser(token);

    if (error || !data?.user) {
      console.error("Auth failed:", error?.message);
      return res.status(401).json({ error: "Your session is invalid or expired. Please sign in again." });
    }

    req.user = data.user;
    next();
  } catch (error) {
    console.error("Authentication error:", error);
    res.status(401).json({ error: "Could not verify your session." });
  }
}
app.get("/api/health", (_req, res) => res.json({ ok: true, app: "BrainBridge" }));
app.use("/api", authenticateUser, aiRoutes);

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(publicDir, "auth.html"));
});

app.use((err, _req, res, _next) => {
  console.error("Unhandled server error:", err);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

app.listen(PORT, () => {
  console.log(`BrainBridge running at http://localhost:${PORT}`);
});
