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
  async function saveCloud(user, appData) {
    const { error } = await supabase.from('forge_user_data').upsert({
      user_id: user.id, app_data: appData, updated_at: new Date().toISOString()
    }, { onConflict: 'user_id' });
    if (error) throw error;
  }

  async function getFocusGroupLookup() {
    const {data,error}=await supabase.from('focus_groups').select('id,name').eq('is_active',true).order('sort_order').order('name');
    if(error) throw error;
    const rows=data||[];
    return {
      byName:new Map(rows.map(row=>[row.name,row.id])),
      byId:new Map(rows.map(row=>[row.id,row.name]))
    };
  }
  function focusNamesToIds(names, lookup) {
    return (Array.isArray(names)?names:[]).map(name=>{
      const id=lookup.byName.get(name);
      if(!id) throw new Error('Unknown focus group: '+name);
      return id;
    });
  }
  function exerciseWithFocusNames(row, lookup) {
    return {
      ...row,
      primary_muscles:(row.primary_focus_group_ids||[]).map(id=>lookup.byId.get(id)).filter(Boolean),
      secondary_muscles:(row.secondary_focus_group_ids||[]).map(id=>lookup.byId.get(id)).filter(Boolean)
    };
  }
  async function loadExerciseData(user) {
    const [managed, custom, focusGroups] = await Promise.all([
      supabase.from('exercise_catalog').select('id,name,category,primary_focus_group_ids,secondary_focus_group_ids,movement_pattern,stability,execution,exercise_type,equipment').order('category').order('name'),
      supabase.from('user_exercises').select('id,name,primary_focus_group_ids,secondary_focus_group_ids,archived_at').eq('user_id',user.id).order('name'),
      getFocusGroupLookup()
    ]);
    if (managed.error) throw managed.error;
    if (custom.error) throw custom.error;
    return {
      managed:(managed.data||[]).map(row=>exerciseWithFocusNames(row,focusGroups)),
      custom:(custom.data||[]).map(row=>exerciseWithFocusNames(row,focusGroups))
    };
  }
  async function createCustomExercise(payload) {
    const {data:{user},error:userError}=await supabase.auth.getUser();
    if(userError||!user) throw userError||new Error('Sign in to save custom exercises.');
    const lookup=await getFocusGroupLookup();
    const {data,error}=await supabase.from('user_exercises').insert({
      user_id:user.id,name:payload.name,
      primary_focus_group_ids:focusNamesToIds(payload.primaryMuscles,lookup),
      secondary_focus_group_ids:focusNamesToIds(payload.secondaryMuscles,lookup)
    }).select().single().abortSignal(AbortSignal.timeout(15000));
    if(error) throw error; return exerciseWithFocusNames(data,lookup);
  }
  async function updateCustomExercise(id,payload) {
    const lookup=await getFocusGroupLookup();
    const {data,error}=await supabase.from('user_exercises').update({
      name:payload.name,
      primary_focus_group_ids:focusNamesToIds(payload.primaryMuscles,lookup),
      secondary_focus_group_ids:focusNamesToIds(payload.secondaryMuscles,lookup),
      updated_at:new Date().toISOString()
    }).eq('id',id).select().single();
    if(error) throw error; return exerciseWithFocusNames(data,lookup);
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

  async function resolveInitialData(user) {
    const local = getLocalData();
    const cloud = await loadCloud(user);
    let appData;
    if (cloud && validAppData(cloud.app_data)) {
      // If a cloud record already exists, use it as the authoritative copy.
      appData = cloud.app_data;
    } else if (validAppData(local)) {
      appData = local;
    } else {
      appData = { programs: [], history: [], active: null };
    }
    if (removeLegacyStarterProgram(appData)) await saveCloud(user, appData);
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
