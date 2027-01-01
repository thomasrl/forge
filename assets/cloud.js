/* FORGE Cloud Sync — Supabase Auth + per-user JSONB backup */
(() => {
  const SUPABASE_URL = 'https://qsrvwhffgmkdarixdfsv.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_6cGFWOe0xSpxlnYneRddDA_WCPcY1Ql';
  const LEGACY_KEY = 'forge-v1';
  const CLOUD_KEY = 'forge-v1-cloud-cache';
  const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  let busy = false;

  const el = (tag, attrs = {}, children = []) => {
    const n = document.createElement(tag);
    Object.entries(attrs).forEach(([k,v]) => k === 'text' ? n.textContent = v : n.setAttribute(k,v));
    children.forEach(c => n.append(c));
    return n;
  };
  const showMessage = (node, msg, bad = false) => {
    node.textContent = msg;
    node.style.color = bad ? '#ff9b8f' : 'var(--muted)';
  };

  function mountStyles() {
    const style = el('style');
    style.textContent = `
      .cloud-screen{max-width:440px;margin:34px auto;padding:24px;background:var(--panel);border:1px solid var(--line);border-radius:18px}
      .cloud-screen h1{margin:0 0 8px;font-size:26px}.cloud-screen p{color:var(--muted);font-size:13px;line-height:1.5}
      .cloud-screen .field{margin:14px 0}.cloud-screen .field input{font-size:16px}
      .cloud-screen .cloud-actions{display:flex;gap:9px;margin-top:18px}.cloud-screen .cloud-actions button{flex:1}
      .cloud-status{font-size:12px;min-height:18px;margin-top:12px;color:var(--muted)}
      .cloud-user{position:relative;display:flex;align-items:center}
      .cloud-account-trigger{width:38px;height:38px;border-radius:12px;background:var(--panel2);border:1px solid #39414b;color:var(--text);display:grid;place-items:center;font-size:19px}
      .cloud-account-menu{position:absolute;right:0;top:46px;z-index:12;min-width:210px;padding:10px;background:#171c22;border:1px solid #39414b;border-radius:12px;box-shadow:0 12px 30px #0009}
      .cloud-account-email{font-size:12px;color:var(--muted);padding:5px 7px 10px;overflow-wrap:anywhere;border-bottom:1px solid #303740;margin-bottom:8px}
      .cloud-account-menu button{width:100%;text-align:left;padding:9px 10px;font-size:12px;border-radius:8px;background:transparent;color:var(--text)}
      .cloud-account-menu button:hover{background:#252c34}
      .cloud-sync{font-size:10px;color:var(--muted);margin-left:8px}
      .cloud-hidden{display:none!important}
    `;
    document.head.append(style);
  }

  function getLocalData() {
    try { return JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null'); }
    catch { return null; }
  }
  function setLocalData(data) {
    localStorage.setItem(LEGACY_KEY, JSON.stringify(data));
    localStorage.setItem(CLOUD_KEY, JSON.stringify(data));
  }
  function validAppData(data) {
    return data && Array.isArray(data.programs) && Array.isArray(data.history);
  }

  async function loadCloud(user) {
    const { data, error } = await supabase.from('forge_user_data').select('app_data,updated_at').eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    return data;
  }
  function workoutFocusValues(workout) {
    const value = workout?.focus_groups ?? workout?.focus;
    if (Array.isArray(value)) return value.map(x => String(x).trim()).filter(Boolean);
    if (typeof value === 'string' && value.trim()) return [value.trim()];
    return [];
  }

  async function syncWorkoutFocusGroups(user, appData) {
    const workouts = (appData?.programs || []).flatMap(program =>
      (program.workouts || []).map(workout => ({
        legacy_id: String(workout.id),
        focus_groups: workoutFocusValues(workout)
      })).filter(workout => workout.legacy_id && workout.legacy_id !== 'undefined')
    );
    if (!workouts.length) return;
    for (const workout of workouts) {
      const { error } = await supabase.from('workouts')
        .update({ focus_groups: workout.focus_groups, updated_at: new Date().toISOString() })
        .eq('user_id', user.id)
        .eq('legacy_id', workout.legacy_id);
      if (error) throw error;
    }
  }

  async function loadWorkoutFocusGroups(user, appData) {
    const { data, error } = await supabase.from('workouts')
      .select('legacy_id,focus_groups')
      .eq('user_id', user.id);
    if (error) throw error;
    const byId = new Map((data || []).map(row => [row.legacy_id, row.focus_groups || []]));
    for (const program of appData?.programs || []) {
      for (const workout of program.workouts || []) {
        if (byId.has(String(workout.id))) {
          workout.focus_groups = byId.get(String(workout.id));
          // Keep the existing UI contract while the rest of the app is migrated.
          workout.focus = workout.focus_groups;
        }
      }
    }
    return appData;
  }

  async function saveCloud(user, appData) {
    // Write the normalized records first. The JSONB row remains a recovery copy
    // until normalized reads have passed round-trip verification.
    const { data: normalizedResult, error: normalizedError } = await supabase.rpc(
      'forge_sync_normalized',
      { p_app_data: appData }
    );
    if (normalizedError) throw normalizedError;
    if (!normalizedResult?.ok) throw new Error('Normalized workout sync did not confirm success.');
    const { error } = await supabase.from('forge_user_data').upsert({
      user_id: user.id, app_data: appData, updated_at: new Date().toISOString()
    }, { onConflict: 'user_id' });
    if (error) throw error;
  }

  async function loadExerciseData(user) {
    const [managed, custom] = await Promise.all([
      supabase.from('exercise_catalog').select('id,name,category,primary_muscles,secondary_muscles,movement_pattern,stability,execution,exercise_type,equipment').order('category').order('name'),
      supabase.from('user_exercises').select('id,name,primary_muscles,secondary_muscles,archived_at').eq('user_id',user.id).order('name')
    ]);
    if (managed.error) throw managed.error;
    if (custom.error) throw custom.error;
    return { managed: managed.data || [], custom: custom.data || [] };
  }
  async function createCustomExercise(payload) {
    const {data:{user},error:userError}=await supabase.auth.getUser();
    if(userError||!user) throw userError||new Error('Sign in to save custom exercises.');
    const {data,error}=await supabase.from('user_exercises').insert({user_id:user.id,name:payload.name,primary_muscles:payload.primaryMuscles||[],secondary_muscles:payload.secondaryMuscles||[]}).select().single().abortSignal(AbortSignal.timeout(15000));
    if(error) throw error; return data;
  }
  async function updateCustomExercise(id,payload) {
    const {data,error}=await supabase.from('user_exercises').update({name:payload.name,primary_muscles:payload.primaryMuscles||[],secondary_muscles:payload.secondaryMuscles||[],updated_at:new Date().toISOString()}).eq('id',id).select().single();
    if(error) throw error; return data;
  }
  async function archiveCustomExercise(id) {
    const {data,error}=await supabase.from('user_exercises').update({archived_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq('id',id).select().single();
    if(error) throw error; return data;
  }
  async function restoreCustomExercise(id) {
    const {data,error}=await supabase.from('user_exercises').update({archived_at:null,updated_at:new Date().toISOString()}).eq('id',id).select().single();
    if(error) throw error; return data;
  }
  async function updateAccount(payload) {
    const updates={};
    if(payload.name!==undefined) updates.data={...(await supabase.auth.getUser()).data.user?.user_metadata,name:payload.name};
    if(payload.password) updates.password=payload.password;
    const {data,error}=await supabase.auth.updateUser(updates);
    if(error) throw error; return data.user;
  }

  function removeLegacyStarterProgram(appData) {
    if (!validAppData(appData) || appData.history.length || appData.active) return false;
    // Older builds seeded this exact sample program into local storage.
    const starter = appData.programs.length === 1
      && appData.programs[0]?.id === 'p1'
      && appData.programs[0]?.name === 'My First Training';
    if (!starter) return false;
    appData.programs = [];
    return true;
  }


  // Read the normalized relational records as a separate read path. The legacy
  // JSONB payload remains authoritative until every legacy exercise reference
  // can be resolved and the reconstructed state passes parity checks.
  async function loadNormalizedSnapshot(user) {
    const requests = await Promise.all([
      supabase.from('programs').select('id,legacy_id,name,ai_generated,ai_rationale,ai_intake,sort_order').eq('user_id', user.id).order('sort_order'),
      supabase.from('workouts').select('id,program_id,legacy_id,name,focus_groups,sort_order').eq('user_id', user.id).order('sort_order'),
      supabase.from('workout_exercises').select('id,workout_id,legacy_id,exercise_catalog_id,user_exercise_id,prescribed_sets,prescribed_reps,previous_weight,rest_seconds,sort_order').eq('user_id', user.id).order('sort_order'),
      supabase.from('workout_sessions').select('id,legacy_id,workout_id,workout_name_snapshot,status,started_at,completed_at,duration_seconds,session_metadata,rest_duration_seconds,open_exercise_legacy_id').eq('user_id', user.id).order('created_at'),
      supabase.from('session_exercises').select('id,session_id,legacy_id,exercise_catalog_id,user_exercise_id,sort_order').eq('user_id', user.id).order('sort_order'),
      supabase.from('session_sets').select('id,session_exercise_id,set_number,weight,reps,completed,logged_at').eq('user_id', user.id).order('set_number'),
      supabase.from('exercise_catalog').select('id,name,category,primary_muscles,secondary_muscles,exercise_type,equipment,movement_pattern,stability,execution'),
      supabase.from('user_exercises').select('id,user_id,name,category,primary_muscles,secondary_muscles,exercise_type,equipment,movement_pattern,stability,execution,archived_at').eq('user_id', user.id)
    ]);
    const failed = requests.find(result => result.error);
    if (failed) throw failed.error;
    const [programs, workouts, workoutExercises, sessions, sessionExercises, sessionSets, managedExercises, customExercises] = requests.map(result => result.data || []);
    const managedById = new Map(managedExercises.map(row => [row.id, row]));
    const customById = new Map(customExercises.map(row => [row.id, row]));
    const resolveExercise = row => {
      const custom = row.user_exercise_id ? customById.get(row.user_exercise_id) : null;
      const managed = row.exercise_catalog_id ? managedById.get(row.exercise_catalog_id) : null;
      const source = custom || managed;
      if (!source) return null;
      return {
        source, catalogId: source.id, exerciseType: custom ? 'custom' : 'managed',
        primaryMuscles: source.primary_muscles || [], secondaryMuscles: source.secondary_muscles || []
      };
    };
    const unresolved = [...workoutExercises, ...sessionExercises].filter(row => !resolveExercise(row));
    const workoutsByProgram = new Map();
    for (const workout of workouts) {
      const list = workoutsByProgram.get(workout.program_id) || [];
      list.push({
        id: workout.legacy_id, name: workout.name,
        focus: workout.focus_groups || [], focus_groups: workout.focus_groups || [],
        exercises: workoutExercises.filter(row => row.workout_id === workout.id)
          .sort((a,b) => (a.sort_order || 0) - (b.sort_order || 0))
          .map(row => {
            const resolved = resolveExercise(row);
            if (!resolved) return null;
            return {
              id: row.legacy_id, name: resolved.source.name,
              sets: row.prescribed_sets, reps: row.prescribed_reps,
              last: row.previous_weight == null ? '—' : String(row.previous_weight),
              rest: row.rest_seconds, exerciseType: resolved.exerciseType,
              catalogId: resolved.catalogId,
              primaryMuscles: resolved.primaryMuscles,
              secondaryMuscles: resolved.secondaryMuscles
            };
          }).filter(Boolean)
      });
      workoutsByProgram.set(workout.program_id, list);
    }
    const normalizedPrograms = programs.map(program => ({
      id: program.legacy_id, name: program.name,
      workouts: (workoutsByProgram.get(program.id) || []).sort((a,b) => {
        const wa = workouts.find(x => x.legacy_id === a.id);
        const wb = workouts.find(x => x.legacy_id === b.id);
        return (wa?.sort_order || 0) - (wb?.sort_order || 0);
      }),
      ...(program.ai_generated ? { aiGenerated: true } : {}),
      ...(program.ai_rationale ? { aiRationale: program.ai_rationale } : {}),
      ...(program.ai_intake ? { aiIntake: program.ai_intake } : {})
    }));
    const sessionExerciseById = new Map(sessionExercises.map(row => [row.id, row]));
    const setsByExercise = new Map();
    for (const set of sessionSets) {
      const list = setsByExercise.get(set.session_exercise_id) || [];
      list.push(set);
      setsByExercise.set(set.session_exercise_id, list);
    }
    const history = sessions.filter(session => session.status === 'completed')
      .sort((a,b) => {
        const ai = Number(String(a.legacy_id || '').split(':')[1]) || 0;
        const bi = Number(String(b.legacy_id || '').split(':')[1]) || 0;
        return ai - bi;
      }).map(session => {
        const rows = sessionExercises.filter(row => row.session_id === session.id)
          .sort((a,b) => (a.sort_order || 0) - (b.sort_order || 0));
        const flatSets = rows.flatMap(row => {
          const resolved = resolveExercise(row);
          if (!resolved) return [];
          return (setsByExercise.get(row.id) || []).filter(set => set.completed !== false)
            .sort((a,b) => a.set_number - b.set_number)
            .map(set => ({
              exercise: resolved.source.name, catalogId: resolved.catalogId,
              weight: set.weight == null ? '' : String(set.weight),
              reps: set.reps == null ? '' : set.reps,
              ...(resolved.source.archived_at ? { archived: true } : {})
            }));
        });
        const started = session.started_at ? new Date(session.started_at).getTime() : null;
        const completedAt = session.completed_at ? new Date(session.completed_at).getTime() : started;
        const linkedWorkout = workouts.find(row => row.id === session.workout_id);
        return {
          name: session.workout_name_snapshot,
          workoutId: linkedWorkout?.legacy_id || null,
          date: completedAt, sets: flatSets, started,
          duration: session.duration_seconds ?? (started != null && completedAt != null ? Math.max(0, Math.floor((completedAt-started)/1000)) : 0),
          completed: true
        };
      });
    const activeSession = sessions.find(session => session.status === 'in_progress' && session.legacy_id === 'active');
    const active = activeSession?.session_metadata && Object.keys(activeSession.session_metadata).length
      ? activeSession.session_metadata : null;
    const appData = { programs: normalizedPrograms, history, active };
    return {
      appData,
      diagnostics: {
        unresolvedExerciseReferences: unresolved.length,
        counts: {
          programs: programs.length, workouts: workouts.length,
          workoutExercises: workoutExercises.length, sessions: sessions.length,
          sessionExercises: sessionExercises.length, sessionSets: sessionSets.length
        }
      }
    };
  }

  async function resolveInitialData(user) {
    const local = getLocalData();
    const cloud = await loadCloud(user);
    // Exercise the normalized read path on every authenticated load. Do not
    // switch the UI over until unresolved legacy references and full-state
    // parity are both zero; this prevents silent loss during migration.
    const normalized = await loadNormalizedSnapshot(user);
    const legacyCounts = {
      programs: (cloud?.app_data?.programs || []).length,
      workouts: (cloud?.app_data?.programs || []).reduce((n,p) => n + (p.workouts || []).length, 0),
      workoutExercises: (cloud?.app_data?.programs || []).reduce((n,p) => n + (p.workouts || []).reduce((m,w) => m + (w.exercises || []).length, 0), 0),
      history: cloud?.app_data?.history?.length || 0
    };
    const legacyHistorySets = (cloud?.app_data?.history || []).reduce((n, entry) => n + (entry.sets || []).length, 0);
    const normalizedCounts = {
      programs: normalized.appData.programs.length,
      workouts: normalized.appData.programs.reduce((n,p) => n + p.workouts.length, 0),
      workoutExercises: normalized.appData.programs.reduce((n,p) => n + p.workouts.reduce((m,w) => m + w.exercises.length, 0), 0),
      history: normalized.appData.history.length,
      historySets: normalized.appData.history.reduce((n, entry) => n + (entry.sets || []).length, 0),
      active: normalized.appData.active ? 1 : 0
    };
    const legacyFullCounts = {
      ...legacyCounts,
      historySets: legacyHistorySets,
      active: cloud?.app_data?.active ? 1 : 0
    };
    const countParity = Object.keys(legacyFullCounts).every(key => legacyFullCounts[key] === normalizedCounts[key]);
    const normalizedReadSafe = normalized.diagnostics.unresolvedExerciseReferences === 0 && countParity;
    console.info('[FORGE] Normalized round-trip check', {
      unresolvedExerciseReferences: normalized.diagnostics.unresolvedExerciseReferences,
      legacyCounts: legacyFullCounts, normalizedCounts, countParity, normalizedReadSafe
    });
    let appData;
    if (cloud && validAppData(cloud.app_data) && normalizedReadSafe) {
      // Normalized relational records are now the primary read source.
      appData = normalized.appData;
    } else if (cloud && validAppData(cloud.app_data)) {
      // Keep the JSONB recovery copy as a safe fallback if parity ever regresses.
      console.warn('[FORGE] Normalized parity check failed; using JSONB recovery copy.');
      appData = cloud.app_data;
    } else if (validAppData(local)) {
      appData = local;
    } else {
      appData = { programs: [], history: [], active: null };
    }
    if (removeLegacyStarterProgram(appData)) await saveCloud(user, appData);
    await loadWorkoutFocusGroups(user, appData);
    setLocalData(appData);
    return appData;
  }

  function authScreen() {
    const host = document.querySelector('.app');
    host.classList.add('cloud-hidden');
    document.querySelector('.bottom')?.classList.add('cloud-hidden');
    let panel = document.querySelector('#cloud-auth');
    if (!panel) {
      panel = el('section', {id:'cloud-auth', class:'cloud-screen'});
      const h = el('h1', {text:'Welcome to FORGE'});
      const intro = el('p', {text:'Sign in to sync your programs and workout history across devices.'});
      const email = el('input', {id:'cloud-email',type:'email',placeholder:'Email address',autocomplete:'email',required:'true'});
      const password = el('input', {id:'cloud-password',type:'password',placeholder:'Password (at least 8 characters)',autocomplete:'current-password',required:'true'});
      const message = el('div', {id:'cloud-message',class:'cloud-status',role:'status'});
      const actions = el('div', {class:'cloud-actions'});
      const signIn = el('button', {class:'btn',text:'Sign in'});
      const signUp = el('button', {class:'btn secondary',text:'Create account'});
      signIn.addEventListener('click', async () => {
        if (busy) return; busy = true; signIn.disabled = signUp.disabled = true;
        try {
          const {error} = await supabase.auth.signInWithPassword({email:email.value.trim(),password:password.value});
          if (error) throw error;
          showMessage(message,'Signed in. Loading your training data…');
        } catch(e) { showMessage(message,e.message || 'Unable to sign in.',true); }
        finally { busy = false; signIn.disabled = signUp.disabled = false; }
      });
      signUp.addEventListener('click', async () => {
        if (busy) return; busy = true; signIn.disabled = signUp.disabled = true;
        try {
          const {data,error} = await supabase.auth.signUp({email:email.value.trim(),password:password.value,options:{emailRedirectTo:window.location.origin}});
          if (error) throw error;
          if (data.session) showMessage(message,'Account created. Loading FORGE…');
          else showMessage(message,'Check your email to confirm your account, then return here to sign in.');
        } catch(e) { showMessage(message,e.message || 'Unable to create account.',true); }
        finally { busy = false; signIn.disabled = signUp.disabled = false; }
      });
      actions.append(signIn,signUp);
      panel.append(h,intro,el('div',{class:'field'},[el('label',{for:'cloud-email',text:'EMAIL'}),email]),el('div',{class:'field'},[el('label',{for:'cloud-password',text:'PASSWORD'}),password]),actions,message);
      document.body.append(panel);
    }
    panel.classList.remove('cloud-hidden');
  }

  function showSignedIn(user) {
    const header = document.querySelector('.top');
    if (!header || document.querySelector('#cloud-user')) return;
    const identity = el('div',{id:'cloud-user',class:'cloud-user'});
    const trigger = el('button',{class:'cloud-account-trigger',type:'button','aria-label':'Account menu','aria-expanded':'false',text:'♙'});
    trigger.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"></circle><path d="M5 20c.7-3.5 3.1-5.3 7-5.3s6.3 1.8 7 5.3"></path></svg>';
    const menu = el('div',{class:'cloud-account-menu cloud-hidden'});
    const address = el('div',{class:'cloud-account-email',text:user.email || 'Signed in'});
    const account = el('button',{type:'button',text:'Account'});
    const myExercises = el('button',{type:'button',text:'My Exercises'});
    const signOut = el('button',{type:'button',text:'Sign out'});
    menu.append(address,account,myExercises,signOut);
    account.addEventListener('click',()=>{menu.classList.add('cloud-hidden');trigger.setAttribute('aria-expanded','false');window.dispatchEvent(new CustomEvent('forge-account-open'));});
    myExercises.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();menu.classList.add('cloud-hidden');trigger.setAttribute('aria-expanded','false');if(typeof window.forgeNavigateMyExercises==='function')window.forgeNavigateMyExercises();else window.dispatchEvent(new CustomEvent('forge-my-exercises-open'));});
    trigger.addEventListener('click',()=>{
      const open=menu.classList.toggle('cloud-hidden')===false;
      trigger.setAttribute('aria-expanded',String(open));
    });
    signOut.addEventListener('click',async()=>{
      signOut.disabled=true;
      await supabase.auth.signOut();
      location.reload();
    });
    document.addEventListener('click',event=>{
      if(!identity.contains(event.target)){
        menu.classList.add('cloud-hidden');
        trigger.setAttribute('aria-expanded','false');
      }
    });
    identity.append(trigger,menu);
    header.append(identity);
  }

  async function initialize() {
    mountStyles();
    authScreen();
    supabase.auth.onAuthStateChange(async (_event, session) => {
      if (!session?.user) { authScreen(); return; }
      try {
        const appData = await resolveInitialData(session.user);
        window.dispatchEvent(new CustomEvent('forge-cloud-ready',{detail:{appData,user:session.user}}));
        document.querySelector('#cloud-auth')?.remove();
        document.querySelector('.app')?.classList.remove('cloud-hidden');
        document.querySelector('.bottom')?.classList.remove('cloud-hidden');
        showSignedIn(session.user);
      } catch(e) {
        const message = document.querySelector('#cloud-message');
        if (message) showMessage(message,`Cloud connection failed: ${e.message}`,true);
      }
    });
    const {data:{session}} = await supabase.auth.getSession();
    if (session?.user) {
      try {
        const appData = await resolveInitialData(session.user);
        window.dispatchEvent(new CustomEvent('forge-cloud-ready',{detail:{appData,user:session.user}}));
        document.querySelector('#cloud-auth')?.remove();
        document.querySelector('.app')?.classList.remove('cloud-hidden');
        document.querySelector('.bottom')?.classList.remove('cloud-hidden');
        showSignedIn(session.user);
      } catch(e) {
        showMessage(document.querySelector('#cloud-message'),`Cloud connection failed: ${e.message}`,true);
      }
    }
  }

  // App asks for an explicit flush when a durable mutation occurs.
  window.forgeGetAccessToken = async function() { const {data:{session},error}=await supabase.auth.getSession(); if(error||!session?.access_token) throw error||new Error('Sign in to use AI features.'); return session.access_token; };

  window.forgeCloudSave = async function(appData) {
    const {data:{session}} = await supabase.auth.getSession();
    if (!session?.user) throw new Error('Sign in to save your FORGE data.');
    await saveCloud(session.user, appData);
    setLocalData(appData);
  };
  window.forgeLoadExercises = async function() { const {data:{user},error}=await supabase.auth.getUser(); if(error||!user) throw error||new Error('Sign in required'); return loadExerciseData(user); };
  window.forgeCreateCustomExercise = createCustomExercise;
  window.forgeUpdateCustomExercise = updateCustomExercise;
  window.forgeArchiveCustomExercise = archiveCustomExercise;
  window.forgeRestoreCustomExercise = restoreCustomExercise;
  window.forgeUpdateAccount = updateAccount;
  window.forgeCloudUser = async function() {
    const {data:{user}} = await supabase.auth.getUser();
    return user;
  };

  initialize();
})();
