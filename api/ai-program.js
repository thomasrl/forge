const SUPABASE_URL = "https://qsrvwhffgmkdarixdfsv.supabase.co";
const SUPABASE_KEY = "sb_publishable_6cGFWOe0xSpxlnYneRddDA_WCPcY1Ql";
const MODEL = "gpt-4.1-mini";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token) return res.status(401).json({ error: "Sign in to use the AI program builder." });
    const auth = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token }
    });
    if (!auth.ok) return res.status(401).json({ error: "Your session has expired. Please sign in again." });
    const user = await auth.json();
    if (!user?.id) return res.status(401).json({ error: "Authentication failed." });
    if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: "OpenAI is not configured on the server." });

    const body = req.body || {};
    const catalog = Array.isArray(body.catalog) ? body.catalog.slice(0, 500).map(x => ({
      id: String(x.id || ""), name: String(x.name || "").slice(0, 100),
      category: x.category || null,
      primaryMuscles: Array.isArray(x.primary_muscles || x.primaryMuscles) ? (x.primary_muscles || x.primaryMuscles) : [],
      secondaryMuscles: Array.isArray(x.secondary_muscles || x.secondaryMuscles) ? (x.secondary_muscles || x.secondaryMuscles) : [],
      movementPattern: x.movement_pattern || x.movementPattern || null,
      stability: x.stability !== null && x.stability !== undefined && Number.isFinite(Number(x.stability)) ? Number(x.stability) : null,
      execution: x.execution || null,
      exerciseType: x.exercise_type || x.exerciseType || null,
      equipment: x.equipment || null
    })).filter(x => x.name) : [];
    if (!catalog.length) return res.status(400).json({ error: "The exercise catalog is empty. Please reload FORGE and try again." });

    const common = "Design evidence-informed resistance-training programming. Use ONLY exercises from the supplied catalog, preserving exact exercise names. Respect the user's equipment and limitations. Balance weekly muscle volume, recovery, movement patterns, and session duration. Avoid redundant exercises and excessive overlap. Prioritize catalog metadata for managed exercises: movementPattern (Push/Pull/Squat/Hinge; null means unclassified and must not be guessed), stability (1-3), execution (Bilateral/Unilateral), exerciseType (Compound/Isolation), equipment (Barbell/Dumbbell/Cable/Machine/Bodyweight), plus primaryMuscles and secondaryMuscles. Use movement patterns to distribute movement coverage, stability to vary support and demand appropriately, execution to balance bilateral and unilateral work, exercise type to balance compound and isolation volume, and equipment to honor limitations and provide practical variety. Do not invent metadata for custom exercises; their focus groups are the reliable classification. Return valid JSON only.";
    let prompt;
    if (body.action === "generate") {
      const intake = body.intake || {};
      prompt = common + "\nCreate a complete program using this intake: " + JSON.stringify(intake) +
        "\nExercise catalog: " + JSON.stringify(catalog) +
        "\nReturn JSON with {name:string, rationale:string, workouts:[{name:string, focus:string[], exercises:[{name:string, sets:number, reps:string, rest:number, primaryMuscles:string[], secondaryMuscles:string[]}]}]}. Create exactly " + Number(intake.days) + " workouts. Fit the requested session length. Use sensible set, rep and rest targets for the goal and experience. Do not include exercises absent from the catalog.";
    } else if (body.action === "regenerate") {
      prompt = common + "\nRegenerate only this workout, keeping the overall program context and intake in mind. Intake: " +
        JSON.stringify(body.intake || {}) + "\nProgram name: " + String(body.programName || "") +
        "\nOther workouts for balance: " + JSON.stringify(body.otherWorkouts || []) +
        "\nWorkout to replace: " + JSON.stringify(body.workout || {}) +
        "\nUser guidance: " + String(body.guidance || "").slice(0, 1200) +
        "\nExercise catalog: " + JSON.stringify(catalog) +
        "\nReturn JSON with {name:string, focus:string[], exercises:[{name:string, sets:number, reps:string, rest:number, primaryMuscles:string[], secondaryMuscles:string[]}]}. Keep workout name appropriate. Do not include exercises absent from catalog.";
    } else return res.status(400).json({ error: "Unknown AI action." });

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        input: [{ role: "system", content: "You are FORGE, an expert strength and hypertrophy program designer. " + common },
                { role: "user", content: prompt }],
        text: { format: { type: "json_object" } },
        max_output_tokens: 5000
      })
    });
    const result = await response.json();
    if (!response.ok) {
      const message = result?.error?.message || "OpenAI could not generate the workout.";
      return res.status(response.status === 429 ? 429 : 502).json({ error: message.slice(0, 400) });
    }
    const output = (result.output || []).flatMap(x => x.content || []).find(x => x.type === "output_text")?.text;
    if (!output) return res.status(502).json({ error: "OpenAI returned an empty response. Please try again." });
    const parsed = JSON.parse(output);
    return res.status(200).json(parsed);
  } catch (error) {
    return res.status(500).json({ error: error?.message || "AI generation failed." });
  }
}
