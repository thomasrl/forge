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

    const common = `Design evidence-informed resistance-training programs using ONLY exercises from the supplied FORGE catalog. Preserve exact exercise names. Respect equipment, limitations, requested muscles, available training days, and session duration. Balance weekly muscle volume, recovery, movement patterns, and session-to-session variety. Avoid redundant exercises and excessive overlap.

EXERCISE METADATA AND HOW TO INTERPRET IT:
- primaryMuscles and secondaryMuscles identify the intended training stimulus. Use primary muscles as the strongest signal when matching an exercise to the requested workout focus; secondary muscles are supporting stimulus, not an equal substitute.
- movementPattern is Push, Pull, Squat, Hinge, or null. Use classified patterns to balance the program across the week. A null value means unclassified: do not guess or penalize it.
- stability is a 1–3 support/stability classification. Lower values indicate less external support; higher values indicate more external support. Use this as a programming-demand signal, not as a direct measure of exercise quality or difficulty.
- execution is Bilateral or Unilateral. Use unilateral work deliberately where it adds value, but do not force it into every workout.
- exerciseType is Compound or Isolation. Compounds efficiently train multiple muscles and are generally useful as primary movements; isolations add targeted volume and should complement, not automatically replace, compounds.
- equipment identifies Barbell, Dumbbell, Cable, Machine, or Bodyweight. Use it to respect user limitations and create practical variety. Equipment alone does not determine whether an exercise is best for strength or hypertrophy.
- Custom exercises may have incomplete metadata. For those, rely on their name and focus groups; never invent missing classifications.

EXPERIENCE-LEVEL SELECTION:
- Beginner: favor understandable, repeatable movements and a manageable mix of stable compounds and isolations. Higher external support (stability 3) can be useful for learning and controlled loading, but do not make every exercise a machine. Include foundational free-weight movements when appropriate. Avoid selecting several technically demanding, low-support movements in the same session.
- Intermediate: use a balanced range of compounds and isolations, free weights and supported exercises, and introduce more unilateral and less-supported work where useful.
- Advanced: use the full catalog where it serves the goal. Select movements with more specificity and variety, and combine demanding compounds with targeted accessories. Advanced does not mean choosing the least-supported or most complicated exercise by default.
- Experience is a programming guide, not a hard eligibility filter. Do not exclude an exercise solely because of its equipment or stability classification.

TRAINING-GOAL SELECTION:
- Strength: prioritize a small number of loadable compound movements as the main lifts, with suitable accessory work. Favor exercises that allow consistent progression and repeatable technique. Do not assume every barbell exercise is automatically superior; match the exercise to the target muscles and movement pattern. Use lower rep ranges and longer rests for main lifts, with moderate-rep accessories.
- Hypertrophy / Build muscle: select a productive combination of compounds and isolations that trains the target muscles through complementary movements. Use equipment and stability variety where useful, and avoid redundant exercises that provide nearly identical stimulus. Use mostly moderate-to-higher rep ranges, with sufficient sets and rests that preserve performance.
- Combination: blend a few strength-oriented compound priorities with enough hypertrophy-oriented accessory volume. Do not simply average all prescriptions; make the priority and role of each exercise clear.
- General fitness: use balanced full-body or split programming appropriate to the available days, with manageable volume and a broad mix of movement patterns.

EXERCISE SELECTION PROCESS:
1. Build the weekly split from the user's days, priorities, and constraints; do not assume a preset split.
2. Assign each workout a clear muscle and/or movement focus.
3. Choose exercises that directly cover that focus, using primary muscles first and secondary muscles to complement.
4. Within each workout, normally include an appropriate compound foundation where suitable, then select isolations or other compounds that fill meaningful gaps. Do not force a compound into a small-muscle or isolation-focused session when it does not fit.
5. Check the full week for coverage of requested priorities, major movement patterns, reasonable muscle frequency, and recovery. Avoid repeating the same exercise across multiple workouts unless there is a clear programming reason.
6. Use stability, execution, exercise type, and equipment together as contextual signals. Do not apply simplistic rules such as "barbell = strength", "machine = beginner", or "isolation = hypertrophy only".
7. Select only as many exercises as fit the requested session length. Prefer a focused, complete workout over padding the list.
8. Use sensible sets, reps, and rest based on goal and experience. Keep weekly volume recoverable; do not inflate sets merely because the user is advanced.
9. Respect explicit user guidance and limitations over generic preferences. If a requested constraint conflicts with the available catalog, make the closest sensible choice and explain the limitation briefly in rationale.
10. Return valid JSON only. Do not invent exercises or metadata.`;    let prompt;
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
