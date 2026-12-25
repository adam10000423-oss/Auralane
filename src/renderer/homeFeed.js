(function (root) {
  "use strict";
  const HOME = "FEmusic_home";
  const TTL = 10 * 60 * 1000;
  const languages = ["en", "zh-TW", "zh-CN", "ja", "ko"];
  const labels = {
    morning: ["Good morning","早安","早上好","おはようございます","좋은 아침이에요"],
    afternoon: ["Good afternoon","午安","下午好","こんにちは","좋은 오후예요"],
    evening: ["Good evening","晚安","晚上好","こんばんは","좋은 저녁이에요"],
    account: ["For {name}","為 {name} 推薦","为 {name} 推荐","{name} さんへのおすすめ","{name} 님의 추천 음악"],
    local: ["Recommendations from your listening on this device.","依這部裝置的聆聽紀錄推薦","根据此设备的收听记录推荐","このデバイスの再生履歴に基づくおすすめ","이 기기의 재생 기록을 기반으로 한 추천"],
    all: ["All","全部","全部","すべて","전체"],
    picks: ["Quick picks","快速選歌","快速选歌","クイック選曲","빠른 선곡"],
    recommended: ["Recommended","推薦","推荐","おすすめ","추천"],
    recent: ["Recently played","最近播放","最近播放","最近再生した曲","최근 재생한 음악"],
    device: ["On this device","這部裝置","此设备","このデバイス","이 기기"],
    edit: ["Customize Home","自訂首頁","自定义首页","ホームを編集","홈 맞춤설정"],
    reorder: ["Drag to reorder","拖曳排序","拖动排序","ドラッグして並べ替え","드래그하여 순서 변경"],
    prev: ["Previous page","上一頁","上一页","前のページ","이전 페이지"],
    next: ["Next page","下一頁","下一页","次のページ","다음 페이지"],
    reset: ["Restore defaults","恢復預設","恢复默认","初期設定に戻す","기본값 복원"],
    more: ["More actions","更多操作","更多操作","その他の操作","더보기"],
    save: ["Done","完成","完成","完了","완료"],
    close: ["Close","關閉","关闭","閉じる","닫기"],
    refresh: ["Refresh","重新整理","刷新","更新","새로고침"],
    loading: ["Loading Home…","正在載入首頁…","正在加载首页…","ホームを読み込み中…","홈 불러오는 중…"],
    failed: ["Could not refresh Home.","無法更新首頁。","无法更新首页。","ホームを更新できません。","홈을 새로고침할 수 없습니다."],
    empty: ["No recommendations yet.","目前沒有推薦內容。","暂无推荐。","おすすめはまだありません。","아직 추천이 없습니다."],
    hidden: ["All sections hidden","所有區塊已隱藏","所有区块已隐藏","すべてのセクションが非表示です","모든 섹션 숨김"],
    retry: ["Try again","重試","重试","再試行","다시 시도"],
    later: ["Could not load more.","無法載入更多推薦。","无法加载更多推荐。","続きを読み込めません。","더 불러올 수 없습니다."],
    unsaved: ["Layout saved for this session only.","這次的排列只會保留到關閉程式。","布局仅在本次会话有效。","今回のみの設定です。","현재 세션에만 저장됩니다."]
  };

  function tracksOf(history) {
    const seen = new Set(), list = [];
    for (const track of history) {
      const id = track?.videoId || track?.id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      list.push(track.id === id ? track : {...track,id});
      if (list.length === 20) break;
    }
    return list;
  }

  function mergeSections(existing, incoming) {
    const signature = section => JSON.stringify([section.title,section.browseId,section.params,
      ...section.tracks.map(t => t.id), ...section.items.map(i => [i.browseId,i.params])]);
    const seen = new Set(existing.map(signature));
    for (const section of incoming) {
      const key = signature(section);
      if (!seen.has(key) && (section.tracks.length || section.items.length)) {
        seen.add(key);
        existing.push(section);
      }
    }
  }

  function create(o) {
    const {state,els,escapeText:esc,standardIconSvg:icon} = o;
    const byId = id => document.getElementById(id);
    const main = document.querySelector(".main"), shelves = els.homeShelves;
    const edit = byId("homeCustomize"), refresh = byId("homeRefresh");
    const dialog = byId("homeLayoutDialog"), next = byId("homeNext");
    const cache = new Map();
    let owner, current, recent, preferences, observer, version = 0, draft;
    const text = key => labels[key][languages.indexOf(state.settings.language)] || o.componentText(labels[key][0]);
    const signed = () => Boolean(state.auth?.signedIn);
    const scope = () => JSON.stringify([o.accountStorageId(),signed(),state.settings.language]);
    const storageKey = () => "auralane:home-layout:v1:" + o.accountStorageId();
    const active = entry => entry === current && owner === scope() && state.activeView === "home" && !state.settings.offlineMode;
    const iconButton = (name, label, attr = "") =>
      '<button type="button" ' + attr + ' title="' + esc(label) + '" aria-label="' + esc(label) + '">' + icon(name) + '</button>';

    function reset() {
      leave();
      if (dialog.open) dialog.close();
      owner = null;
      cache.clear();
      recent = null;
      current = null;
      state.homeResult = null;
      state.homeLoaded = false;
      shelves._sections = [];
      els.homeChips._items = [];
      state.homeChips = [];
      state.homeParams = null;
      state.homeBrowseId = HOME;
      shelves.replaceChildren();
      els.homeChips.replaceChildren();
    }

    function ensureOwner() {
      if (owner === scope()) return;
      reset();
      owner = scope();
      preferences = {order:[],hidden:[]};
      try {
        const stored = JSON.parse(localStorage.getItem(storageKey()));
        if (Array.isArray(stored?.order) && Array.isArray(stored?.hidden)) preferences = stored;
      } catch { /* Unavailable storage does not prevent browsing. */ }
    }

    function remember() {
      if (!current || !current.result) return;
      current.top = main.scrollTop;
      current.offsets = new Map(Array.from(shelves.querySelectorAll(".home-rail"), rail => [rail._key, rail.scrollLeft]));
      current.chipOffset = els.homeChips.scrollLeft;
    }

    function leave() {
      remember();
      version++;
      observer?.disconnect();
      shelves.removeAttribute("aria-busy");
    }

    function orderOf(entries, layout) {
      const positions = new Map(layout.order.map((key,i) => [key,i]));
      return entries.slice().sort((a,b) => (positions.get(a.key) ?? Infinity) - (positions.get(b.key) ?? Infinity));
    }

    function sectionsFor(entry) {
      const history = entry.all ? (recent?.tracks.length ? recent.tracks : tracksOf(state.queueHistory || [])) : [];
      const result = [];
      if (history.length) result.push({key:"recent",title:text("recent"),tracks:history,items:[],
        subtitle:recent?.tracks.length ? "" : text("device"), layout:"tracks", accountHistory:!!recent?.tracks.length});
      const counts = new Map();
      for (const section of entry.result?.sections || []) {
        if (history.length && labels.recent.some(name => section.title?.trim().toLowerCase() === name.toLowerCase())) continue;
        const id = JSON.stringify([section.browseId || "", section.title]);
        const index = counts.get(id) || 0;
        counts.set(id,index + 1);
        result.push({...section,key:id + ":" + index});
      }
      return result;
    }

    function itemsOf(section) {
      // Positive indexes address songs; negative ones address browse items.
      const items = section.order?.length ? section.order.map(n => n < 0 ? section.items[-1-n] : section.tracks[n])
        : [...section.tracks,...section.items];
      return items.filter(item => item && (!o.isTrackItem(item) || !state.libraryExtensions || state.libraryExtensions.allows(item)));
    }

    function renderItem(item, index, kind) {
      const track = o.isTrackItem(item);
      const playing = track && state.currentTrack?.id === item.id;
      const row = kind === "tracks";
      const title = esc(item.title || ""), subtitle = esc(item.artist || item.subtitle || "");
      const image = o.listArtwork(item,row ? 144 : 480);
      const indicator = track ? '<span class="home-play" data-playback-indicator><span>' +
        icon(playing && state.playing ? "pause" : "play") + '</span></span>' : "";
      const art = '<span class="home-art" ' + image + '>' + indicator + '</span>';
      const label = '<span class="home-caption"><strong>' + title + '</strong><small>' + subtitle + '</small></span>';
      const tag = row ? "row" : "card";
      const attributes = track ? ' data-track-id="' + esc(item.id) + '"' : "";
      return '<div class="home-item ' + tag + (playing ? ' active' : '') + '" data-index="' + index + '"' + attributes + '>' +
        '<button class="home-open" type="button" title="' + title + '">' + art + label + '</button>' +
        '<button type="button" data-more-trigger class="home-item-more" aria-label="' + esc(text("more")) + ': ' + title +
        '" title="' + esc(text("more")) + '">' + icon("more") + '</button></div>';
    }

    const resize = new ResizeObserver(entries => {
      for (const {target} of entries) edges(target);
    });
    function edges(rail) {
      const position = Math.abs(rail.scrollLeft);
      rail.previousElementSibling.disabled = position < 2;
      rail.nextElementSibling.disabled = position + rail.clientWidth >= rail.scrollWidth - 2;
    }
    function shelf(section, index, items) {
      const kind = items.every(item => item.type === "artist") ? "circle" :
        section.layout === "tracks" && items.every(o.isTrackItem) ? "tracks" : section.layout === "video" ? "video" :
        !section.layout && items.every(o.isTrackItem) ? "tracks" : "square";
      const node = document.createElement("section");
      node.className = "home-band";
      node.dataset.kind = kind;
      node.dataset.i18nSkip = "";
      const title = esc(section.title || text("recommended"));
      const link = section.accountHistory ? 'data-home-history' : section.browseId ? 'data-home-more="' + index + '"' : "";
      node.innerHTML = '<h2>' + (link ? '<button type="button" ' + link + '>' + title + icon("arrow-down") + '</button>' : title) + '</h2>' +
        (section.subtitle ? '<div class="home-description">' + esc(section.subtitle) + '</div>' : '') +
        '<div class="home-strip">' +
        iconButton("arrow-up", text("prev"), 'class="home-step" data-step="-1"') +
        '<div class="home-rail" role="group" aria-label="' + title + '">' +
        items.map((item,i) => renderItem(item,i,kind)).join("") + '</div>' +
        iconButton("arrow-down", text("next"), 'class="home-step" data-step="1"') + '</div>';
      const rail = node.querySelector(".home-rail");
      rail._key = section.key;
      rail._items = items;
      rail._queueSource = o.queueSource(section.key === "recent" ? "history" : "home", section.title);
      rail.addEventListener("scroll", () => edges(rail), {passive:true});
      resize.observe(rail);
      return node;
    }
    shelves.addEventListener("click", event => {
      const step = event.target.closest("[data-step]");
      if (step) {
        const rail = step.parentElement.querySelector(".home-rail");
        const sign = getComputedStyle(rail).direction === "rtl" ? -1 : 1;
        rail.scrollBy({left:sign * Number(step.dataset.step) * rail.clientWidth,
          behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
      }
      if (event.target.closest("[data-home-history]")) o.loadHistory();
    });

    function skeleton() {
      return '<div class="home-ghost" aria-hidden="true"><i></i><div>' + '<span></span>'.repeat(6) + '</div></div>';
    }
    function header(entry) {
      const hour = new Date().getHours();
      els.homeGreeting.textContent = text(hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening");
      els.homeSubtitle.textContent = signed() ? text("account").replace("{name}", () => state.auth.account?.name || "YouTube Music") : text("local");
      refresh.innerHTML = icon("refresh");
      refresh.title = refresh.ariaLabel = text("refresh");
      edit.innerHTML = icon("settings");
      edit.title = edit.ariaLabel = text("edit");
      o.renderHomeChips(state.homeChips,entry.params,entry.browseId);
      els.homeChips.scrollLeft = entry.chipOffset || 0;
      const chip = els.homeChips.querySelector(".active");
      if (chip) {
        const bounds = els.homeChips.getBoundingClientRect(), item = chip.getBoundingClientRect();
        if (item.right > bounds.right || item.left < bounds.left) els.homeChips.scrollLeft += item.left - bounds.left;
      }
    }

    function show(entry, append = false) {
      if (!active(entry)) return;
      const list = sectionsFor(entry);
      entry.sections = list;
      edit.hidden = !entry.all || !list.length;
      const visible = entry.all ? orderOf(list,preferences).filter(s => !preferences.hidden.includes(s.key)) : list;
      const prior = shelves._sections || [];
      const keep = append && prior.every((section,i) => visible[i]?.key === section.key);
      if (!keep) {
        resize.disconnect();
        shelves.replaceChildren();
      }
      shelves._sections = visible;
      const fragment = document.createDocumentFragment();
      for (let i = keep ? prior.length : 0; i < visible.length; i++) {
        const items = itemsOf(visible[i]);
        if (items.length) fragment.append(shelf(visible[i],i,items));
      }
      shelves.append(fragment);
      if (!keep) {
        for (const rail of shelves.querySelectorAll(".home-rail")) {
          rail.scrollLeft = entry.offsets?.get(rail._key) || 0;
        }
        main.scrollTop = entry.top || 0;
      }
      const empty = !shelves.childElementCount;
      els.homeFallbackActions.classList.toggle("hidden", !empty || !!entry.token || !!list.length);
      els.homeStatus.textContent = entry.failed ? text("failed") :
        empty && !entry.token ? text(list.length && !visible.length ? "hidden" : "empty") : "";
      if (entry.failed) els.homeStatus.insertAdjacentHTML("beforeend", '<button type="button" class="secondary" data-home-retry>' + text("retry") + '</button>');
      watch(entry);
    }

    function watch(entry) {
      observer?.disconnect();
      next.hidden = !entry.token;
      if (!entry.token) return;
      if (entry.error) {
        next.innerHTML = '<span role="status">' + text("later") + '</span><button type="button" class="secondary">' + text("retry") + '</button>';
        return;
      }
      next.innerHTML = skeleton();
      observer = new IntersectionObserver(records => {
        if (records.some(record => record.isIntersecting)) loadNext(entry);
      }, {root:main,rootMargin:"0px 0px 600px 0px"});
      observer.observe(next);
    }
    async function loadNext(entry) {
      if (!active(entry) || entry.busy || !entry.token) return;
      entry.busy = true;
      next.innerHTML = skeleton();
      const continuation = entry.token;
      try {
        const page = await root.metro.home({params:entry.params,browseId:entry.browseId,continuation,language:state.settings.language});
        if (cache.get(entry.key) !== entry) return;
        entry.tokens.add(continuation);
        const before = entry.result.sections.length;
        mergeSections(entry.result.sections, o.normalizeHomeSections(page));
        const token = page.continuations?.[0]?.token;
        entry.token = token && !entry.tokens.has(token) && entry.result.sections.length > before ? token : null;
        entry.error = false;
      } catch {
        entry.error = true;
      } finally {
        entry.busy = false;
        if (active(entry)) show(entry,true);
      }
    }
    next.addEventListener("click", event => {
      if (event.target.closest("button")) loadNext(current);
    });
    els.homeStatus.addEventListener("click", event => {
      if (event.target.closest("[data-home-retry]")) load(state.homeParams,state.homeBrowseId,true);
    });
    function entryFor(params, browseId) {
      return {params,browseId,all:!params && browseId === HOME, key:JSON.stringify([params,browseId]), tokens:new Set()};
    }
    function accept(entry, value) {
      const page = o.asPageResult(value);
      if (page.chips.length) {
        if (entry.all) state.homeChips = page.chips;
        else if (!state.homeChips.length) state.homeChips = page.chips;
      }
      const sections = [];
      mergeSections(sections, o.normalizeHomeSections(page));
      entry.result = {...page,sections};
      entry.token = page.continuations[0]?.token;
      entry.time = Date.now();
      cache.set(entry.key,entry);
      if (cache.size > 6) cache.delete(cache.keys().next().value);
      state.homeResult = entry.result;
      state.homeLoaded = true;
      header(entry);
      show(entry);
    }

    function select(entry) {
      current = entry;
      state.homeParams = entry.params;
      state.homeBrowseId = entry.browseId;
      state.homeResult = entry.result || null;
      els.homeQuickPicks.replaceChildren();
      els.homeFallbackActions.classList.add("hidden");
      next.hidden = true;
    }
    function render(value,params,browseId) {
      ensureOwner();
      leave();
      const entry = entryFor(params,browseId);
      select(entry);
      accept(entry,value);
    }
    function loadRecent(force) {
      if (!signed() || (!force && recent && Date.now() - recent.time < TTL)) return;
      const request = recent = {tracks:recent?.tracks || [],time:Date.now()};
      root.metro.history().then(history => {
        if (recent !== request || owner !== scope()) return;
        request.tracks = tracksOf((history?.sections || []).flatMap(s => s.tracks || []));
        if (current?.all && current.result && active(current)) {
          remember();
          show(current);
        }
      }).catch(() => { if (request === recent) request.time = 0; });
    }
    async function load(params,browseId,force) {
      ensureOwner();
      if (state.activeView === "home") remember();
      const request = ++version;
      observer?.disconnect();
      o.switchView("home");
      if (state.settings.offlineMode) {
        shelves.removeAttribute("aria-busy");
        current = null;
        edit.hidden = next.hidden = true;
        resize.disconnect();
        els.homeStatus.textContent = "";
        return o.renderOfflineHome(() => request === version && state.settings.offlineMode);
      }
      const fresh = entryFor(params,browseId);
      const cached = cache.get(fresh.key);
      const hit = !force && cached && Date.now() - cached.time < TTL;
      const entry = hit ? cached : fresh;
      if (entry.all) loadRecent(force);
      select(entry);
      header(entry);
      if (hit) {
        shelves.removeAttribute("aria-busy");
        cache.delete(entry.key);
        cache.set(entry.key,entry);
        show(entry);
        return;
      }
      edit.hidden = true;
      resize.disconnect();
      shelves.innerHTML = skeleton().repeat(3);
      shelves.setAttribute("aria-busy","true");
      els.homeStatus.textContent = text("loading");
      main.scrollTop = 0;
      try {
        const data = await root.metro.home({params,browseId,language:state.settings.language});
        if (request !== version || !active(entry)) return;
        if (!force && cached) {
          entry.top = cached.top;
          entry.offsets = cached.offsets;
        }
        accept(entry,data);
      } catch {
        if (request !== version || !active(entry)) return;
        const fallback = cached || entry;
        fallback.failed = true;
        fallback.time = 0;
        fallback.result ||= {sections:[]};
        select(fallback);
        state.homeLoaded = true;
        show(fallback);
      } finally {
        if (request === version) shelves.removeAttribute("aria-busy");
      }
    }

    const rows = dialog.querySelector(".workspace-dialog-body");
    let drag;
    function layoutRows() {
      finishDrag(false);
      rows.innerHTML = draft.rows.map((section,i) =>
        '<div class="home-option"><label><input type="checkbox" ' + (draft.hidden.has(section.key) ? "" : "checked") +
        '><span>' + esc(section.title) + '</span></label>' +
        '<span class="home-grip" tabindex="0" role="slider" aria-orientation="vertical" aria-valuemin="1" ' +
        'aria-valuemax="' + draft.rows.length + '" aria-valuenow="' + (i + 1) + '" title="' + esc(text("reorder")) +
        '" aria-label="' + esc(text("reorder") + ": " + section.title) + '">' + icon("grip-vertical") + '</span></div>').join("");
      rows.scrollTop = 0;
    }
    function moveRow(from, to) {
      if (from === to || !draft.rows[to]) return;
      const [section] = draft.rows.splice(from,1);
      draft.rows.splice(to,0,section);
      draft.reset = false;
      const row = rows.children[from];
      rows.insertBefore(row, rows.children[to + (to > from ? 1 : 0)] || null);
      Array.from(rows.children).forEach((node,i) => node.querySelector(".home-grip").setAttribute("aria-valuenow",i + 1));
    }
    rows.addEventListener("keydown", event => {
      if (drag || !event.target.matches(".home-grip")) return;
      const from = Number(event.target.getAttribute("aria-valuenow")) - 1;
      const to = {ArrowUp:from-1,ArrowDown:from+1,Home:0,End:draft.rows.length-1}[event.key];
      if (!Number.isInteger(to)) return;
      event.preventDefault();
      event.stopPropagation();
      moveRow(from,to);
      event.target.focus({preventScroll:true});
      event.target.scrollIntoView({block:"nearest"});
    });

    // Keep the original DOM order until drop. Scrolling changes the pointer's
    // position in the list, even when the pointer itself is stationary.
    function positionDrag() {
      const d = drag;
      const origin = d.boxes[d.from];
      const delta = d.y - d.start + rows.scrollTop - d.scroll;
      const offset = Math.max(d.boxes[0].top - origin.top, Math.min(delta, d.boxes.at(-1).bottom - origin.bottom));
      d.row.style.translate = "0 " + offset + "px";
      const center = origin.top + origin.height / 2 + offset;
      let to = d.from;
      while (to > 0 && center < d.boxes[to].top) to--;
      while (to < d.boxes.length - 1 && center > d.boxes[to].bottom) to++;
      if (to === d.to) return;
      d.to = to;
      d.nodes.forEach((node,i) => {
        if (i === d.from) return;
        const shift = i >= to && i < d.from ? 1 : i <= to && i > d.from ? -1 : 0;
        node.style.translate = shift ? "0 " + shift * origin.height + "px" : "";
      });
    }
    function scrollDrag() {
      const d = drag;
      const edge = Math.min(44,d.bounds.height/4);
      const speed = Math.max(-1,Math.min(1,d.y < d.bounds.top + edge
        ? (d.y - d.bounds.top - edge) / edge : Math.max(0,(d.y - d.bounds.bottom + edge) / edge)));
      const before = rows.scrollTop;
      rows.scrollTop += Math.round(speed * 12);
      if (rows.scrollTop !== before) positionDrag();
      d.frame = rows.scrollTop !== before ? requestAnimationFrame(scrollDrag) : 0;
    }
    function finishDrag(commit) {
      if (!drag) return;
      const d = drag;
      drag = null;
      d.controller.abort();
      cancelAnimationFrame(d.frame);
      if (rows.hasPointerCapture(d.id)) rows.releasePointerCapture(d.id);
      if (!d.nodes) return;
      rows.classList.remove("is-sorting");
      d.row.classList.remove("is-dragging");
      for (const node of d.nodes) node.style.translate = "";
      if (commit) moveRow(d.from,d.to);
    }
    rows.addEventListener("pointerdown", event => {
      const row = event.target.closest(".home-option");
      if (drag || !row || !event.isPrimary || event.button !== 0 || event.target.closest("input")) return;
      if (event.pointerType === "touch" && !event.target.closest(".home-grip")) return;
      const controller = new AbortController();
      const options = {signal:controller.signal};
      const d = drag = {row,controller,id:event.pointerId,start:event.clientY,scroll:rows.scrollTop};
      window.addEventListener("pointermove", e => {
        if (e.pointerId !== d.id) return;
        d.y = e.clientY;
        if (!d.nodes) {
          if (Math.abs(d.y - d.start) < 4) return;
          rows.setPointerCapture(d.id);
          d.nodes = Array.from(rows.children);
          d.from = d.to = d.nodes.indexOf(row);
          d.bounds = rows.getBoundingClientRect();
          d.boxes = d.nodes.map(node => node.getBoundingClientRect());
          rows.classList.add("is-sorting");
          row.classList.add("is-dragging");
        }
        positionDrag();
        if (!d.frame) d.frame = requestAnimationFrame(scrollDrag);
      },options);
      window.addEventListener("pointerup", e => {
        if (e.pointerId === d.id) finishDrag(true);
      },options);
      window.addEventListener("pointercancel", e => {
        if (e.pointerId === d.id) finishDrag(false);
      },options);
      window.addEventListener("blur", () => finishDrag(false),options);
    });
    rows.addEventListener("lostpointercapture", event => {
      if (event.target === rows && event.pointerId === drag?.id) finishDrag(false);
    });
    dialog.addEventListener("cancel", event => {
      if (!drag) return;
      event.preventDefault();
      finishDrag(false);
    });
    dialog.addEventListener("close", () => finishDrag(false));
    edit.addEventListener("click", () => {
      if (!current?.sections || !current.all) return;
      draft = {rows:orderOf(current.sections,preferences),hidden:new Set(preferences.hidden)};
      byId("homeLayoutTitle").textContent = text("edit");
      const close = dialog.querySelector("[data-home-close]");
      close.innerHTML = icon("close");
      close.title = close.ariaLabel = text("close");
      dialog.querySelector("[data-home-reset]").textContent = text("reset");
      dialog.querySelector("[data-home-save]").textContent = text("save");
      layoutRows();
      dialog.showModal();
    });
    dialog.addEventListener("change", event => {
      const row = event.target.closest(".home-option");
      if (!row) return;
      const section = draft.rows[Array.from(row.parentElement.children).indexOf(row)];
      if (event.target.checked) draft.hidden.delete(section.key);
      else draft.hidden.add(section.key);
    });
    dialog.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.hasAttribute("data-home-close")) return dialog.close();
      if (button.hasAttribute("data-home-reset")) {
        draft = {rows:current.sections.slice(),hidden:new Set(),reset:true};
        layoutRows();
      }
      if (button.hasAttribute("data-home-save")) {
        const keys = draft.rows.map(s => s.key);
        const order = draft.reset ? [] : keys.concat(preferences.order.filter(k => !keys.includes(k))).slice(0,300);
        preferences = {order,hidden:[...draft.hidden]};
        try { localStorage.setItem(storageKey(),JSON.stringify(preferences)); }
        catch { o.toast(text("unsaved"),true); }
        dialog.close();
        remember();
        current.top = 0;
        show(current);
      }
    });
    return {load,render,leave,reset,text,
      invalidateRecent() { if (recent) recent.time = 0; },
      redraw() { if (current?.result && active(current)) { remember(); show(current); } }
    };
  }
  root.AuralaneHome = {create,strings:Object.values(labels).map(values => values[0])};
})(window);
