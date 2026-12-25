const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const htmlPath = path.join(root, "src", "renderer", "index.html");
const rendererPath = path.join(root, "src", "renderer", "app.js");
const outputPath = path.join(root, "src", "renderer", "i18n.generated.js");
const html = fs.readFileSync(htmlPath, "utf8");
const rendererSource = fs.readFileSync(rendererPath, "utf8");

const decodeHtml = (value) => String(value || "")
  .replace(/&amp;/g, "&")
  .replace(/&quot;/g, "\"")
  .replace(/&#39;|&#039;/g, "'")
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&times;/g, "×")
  .replace(/&#\d+;/g, " ")
  .replace(/\s+/g, " ")
  .trim();

const sources = new Set();
for (const label of ["Top", "Songs", "Song"]) sources.add(label);
for (const match of html.matchAll(/>([^<>]+)</g)) {
  const text = decodeHtml(match[1]);
  if (text && /[A-Za-z]/.test(text)) sources.add(text);
}
for (const match of html.matchAll(/(?:placeholder|title|aria-label)="([^"]+)"/g)) {
  const text = decodeHtml(match[1]);
  if (text && /[A-Za-z]/.test(text)) sources.add(text);
}
for (const match of rendererSource.matchAll(/>([^<>{}\n]+)</g)) {
  const text = decodeHtml(match[1]);
  if (!text || text.length > 180 || !/[A-Za-z]/.test(text) || /[=;`]|&&/.test(text)) continue;
  if (/^[A-Za-z_$][\w$.]*$/.test(text) && text.includes(".")) continue;
  sources.add(text);
}
for (const match of rendererSource.matchAll(/(?:placeholder|title|aria-label)=["']([^"'${}]+)["']/g)) {
  const text = decodeHtml(match[1]);
  if (text && text.length <= 180 && /[A-Za-z]/.test(text)) sources.add(text);
}
for (const match of rendererSource.matchAll(/componentText\(["']([^"']+)["']\)/g)) {
  const text = decodeHtml(match[1]);
  if (text && text.length <= 180 && /[A-Za-z]/.test(text)) sources.add(text);
}

const protectedNames = [
  "Auralane", "YouTube Music", "YouTube", "BetterLyrics", "LRCLIB", "KuGou",
  "Paxsenix", "LyricsPlus", "Lyrics.ovh", "LRC", "DSP", "ReplayGain",
  "lrc.red", "BiniLyrics", "Unison", "BetterLyrics Portato", "Genius"
];
const languageTargets = {
  "zh-TW": "zh-TW",
  "zh-CN": "zh-CN",
  ja: "ja",
  ko: "ko"
};
const separator = "\n<<<AURALANE_I18N_SPLIT_7F3A>>>\n";

const overrides = {
  "zh-TW": {
    "No results found.":"找不到搜尋結果。", "No results match these filters.":"沒有符合目前篩選條件的結果。",
    "Top":"全部", "Songs":"歌曲", "Song":"歌曲", "{count} results":"{count} 筆結果",
    "Unfollow":"取消關注", "Follow":"關注", "Artist":"藝人", "Artists":"藝人", "{count} tracks":"{count} 首歌曲", "{count} downloaded":"已下載 {count} 首", "{count} sections":"{count} 個分類", "{count} related artists":"{count} 位相關藝人",
    "Finding the most replayed part...":"正在尋找重播次數最多的片段…", "No replay heatmap is available for this song.":"這首歌沒有可用的重播熱區資料。", "Playing the most replayed part.":"正在播放重播次數最多的片段。", "Could not find the best part. Check your connection and retry.":"無法取得精華片段，請檢查連線後重試。",
    "Library": "音樂庫", "Your Library": "你的音樂庫", "Library health": "音樂庫狀態", "Library filters": "音樂庫篩選", "Library & sync": "音樂庫與同步", "Local library": "本地音樂庫", "Offline Library": "離線音樂庫", "Initial Library ordering": "音樂庫預設排序", "Refresh Library when opening the Library page": "開啟音樂庫時重新整理",
    "Could not load this artist. Check your connection and retry.": "無法載入藝人頁，請檢查連線後重試。", "Search failed. Check your connection and retry.": "搜尋失敗，請檢查連線後重試。", "{count} results: {query}": "搜尋「{query}」：{count} 筆結果", "Checking follow state": "正在確認關注狀態", "Following": "關注中", "Unfollowing": "取消關注中",
    "Use the official web player if direct audio fails; the site may require verification.": "直接音源播放失敗時可使用官方網頁播放器；網站可能要求驗證。",
    "Best part": "精華片段",
    "Play from the beginning": "從頭播放",
    "Autoplay recommendations":"播放完畢後接續推薦歌曲",
    Spotify: "Spotify", Replay: "聆聽回顧", "Other versions": "其他版本",
    "Back to artist": "返回藝人頁",
    Play: "播放", Pause: "暫停", Search: "搜尋", Copy: "複製", Share: "分享",
    Translate: "翻譯", Romanize: "羅馬拼音", Duet: "雙人", Timeline: "時間軸",
    More: "更多", Reload: "重新載入", Reset: "重設", Sync: "同步", Find: "尋找",
    Use: "使用", Preview: "預覽", Close: "關閉", Save: "儲存", Delete: "刪除",
    Rename: "重新命名", Refresh: "重新整理", Back: "返回", Next: "下一首",
    Previous: "上一首", Shuffle: "隨機播放", Follow: "追蹤", Radio: "電台",
    Import: "匯入", Export: "匯出", All: "全部", Recent: "最近", Artists: "藝人",
    Albums: "專輯", Podcasts: "Podcast", Settings: "設定", Lyrics: "歌詞",
    Queue: "佇列", General: "一般", Playback: "播放", Storage: "儲存空間",
    "Timing adjustment": "時間微調", "Auto translate next songs": "自動翻譯下一首歌曲",
    "Clear local music": "清除本地音樂", "Change the current filters or rescan your folders.": "變更目前的篩選條件或重新掃描資料夾。",
    "No local music yet": "尚無本地音樂", "Add a folder to build your local music library.": "新增資料夾以建立本地音樂庫。"
  },
  "zh-CN": {
    "No results found.":"未找到搜索结果。", "No results match these filters.":"没有符合当前筛选条件的结果。",
    "Top":"全部", "Songs":"歌曲", "Song":"歌曲", "{count} results":"{count} 条结果",
    "Unfollow":"取消关注", "Follow":"关注", "{count} tracks":"{count} 首歌曲", "{count} downloaded":"已下载 {count} 首", "{count} sections":"{count} 个分类", "{count} related artists":"{count} 位相关艺人",
    "Finding the most replayed part...":"正在查找重播次数最多的片段…", "No replay heatmap is available for this song.":"这首歌没有可用的重播热区数据。", "Playing the most replayed part.":"正在播放重播次数最多的片段。", "Could not find the best part. Check your connection and retry.":"无法获取精彩片段，请检查连接后重试。",
    "Library": "音乐库", "Your Library": "你的音乐库", "Library health": "音乐库状态", "Library filters": "音乐库筛选", "Library & sync": "音乐库与同步", "Local library": "本地音乐库", "Offline Library": "离线音乐库", "Initial Library ordering": "音乐库默认排序", "Refresh Library when opening the Library page": "打开音乐库时刷新",
    "Could not load this artist. Check your connection and retry.": "无法加载艺人页面，请检查连接后重试。", "Search failed. Check your connection and retry.": "搜索失败，请检查连接后重试。", "{count} results: {query}": "搜索“{query}”：{count} 条结果", "Checking follow state": "正在确认关注状态", "Following": "关注中", "Unfollowing": "取消关注中",
    "Use the official web player if direct audio fails; the site may require verification.": "直接音源播放失败时可使用官方网页播放器；网站可能要求验证。",
    "Best part": "精彩片段",
    "Play from the beginning": "从头播放",
    "Autoplay recommendations":"播放完毕后接续推荐歌曲",
    Spotify: "Spotify", Replay: "收听回顾", "Other versions": "其他版本",
    "Back to artist": "返回艺人页",
    Play: "播放", Pause: "暂停", Search: "搜索", Copy: "复制", Share: "分享",
    Translate: "翻译", Romanize: "罗马拼音", Duet: "双人", Timeline: "时间轴",
    More: "更多", Reload: "重新加载", Reset: "重置", Sync: "同步", Find: "查找",
    Use: "使用", Preview: "预览", Close: "关闭", Save: "保存", Delete: "删除",
    Rename: "重命名", Refresh: "刷新", Back: "返回", Next: "下一首",
    Previous: "上一首", Shuffle: "随机播放", Follow: "关注", Radio: "电台",
    Import: "导入", Export: "导出", All: "全部", Recent: "最近", Artists: "艺人",
    Albums: "专辑", Podcasts: "播客", Settings: "设置", Lyrics: "歌词",
    Queue: "队列", General: "常规", Playback: "播放", Storage: "存储空间",
    "Timing adjustment": "时间微调", "Auto translate next songs": "自动翻译下一首歌曲",
    "Clear local music": "清除本地音乐", "Change the current filters or rescan your folders.": "更改当前筛选条件或重新扫描文件夹。",
    "No local music yet": "暂无本地音乐", "Add a folder to build your local music library.": "添加文件夹以建立本地音乐库。"
  },
  ja: {
    "No results found.":"検索結果がありません。", "No results match these filters.":"このフィルターに一致する結果がありません。",
    "Top":"すべて", "Songs":"曲", "Song":"曲", "{count} results":"{count} 件",
    "Unfollow":"フォロー解除", "{count} tracks":"{count} 曲", "{count} downloaded":"ダウンロード済み {count} 曲", "{count} sections":"{count} セクション", "{count} related artists":"関連アーティスト {count} 組",
    "Finding the most replayed part...":"最も再生された部分を検索中…", "No replay heatmap is available for this song.":"この曲には再生ヒートマップがありません。", "Playing the most replayed part.":"最も再生された部分を再生中。", "Could not find the best part. Check your connection and retry.":"ハイライトを取得できません。接続を確認して再試行してください。",
    "Could not load this artist. Check your connection and retry.": "アーティストを読み込めません。接続を確認して再試行してください。", "Search failed. Check your connection and retry.": "検索できません。接続を確認して再試行してください。", "{count} results: {query}": "「{query}」の検索結果：{count} 件", "Checking follow state": "フォロー状態を確認中", "Following": "フォロー中", "Unfollowing": "フォロー解除中",
    "Use the official web player if direct audio fails; the site may require verification.": "直接再生できない場合は公式ウェブプレーヤーを利用できます。サイトで確認を求められる場合があります。",
    "Best part": "ハイライト",
    "Play from the beginning": "最初から再生",
    "Autoplay recommendations":"キュー終了後におすすめを再生",
    Spotify: "Spotify", Replay: "リプレイ", "Other versions": "他のバージョン",
    "Back to artist": "アーティストページに戻る",
    Play: "再生", Pause: "一時停止", Search: "検索", Copy: "コピー", Share: "共有",
    Translate: "翻訳", Romanize: "ローマ字", Duet: "デュエット", Timeline: "タイムライン",
    More: "その他", Reload: "再読み込み", Reset: "リセット", Sync: "同期", Find: "検索",
    Use: "使用", Preview: "プレビュー", Close: "閉じる", Save: "保存", Delete: "削除",
    Rename: "名前を変更", Refresh: "更新", Back: "戻る", Next: "次へ",
    Previous: "前へ", Shuffle: "シャッフル", Follow: "フォロー", Radio: "ラジオ",
    Import: "インポート", Export: "エクスポート", All: "すべて", Recent: "最近",
    Artists: "アーティスト", Albums: "アルバム", Podcasts: "ポッドキャスト",
    Settings: "設定", Lyrics: "歌詞", Queue: "キュー", General: "一般",
    Playback: "再生", Storage: "ストレージ", "Timing adjustment": "タイミング調整",
    "Auto translate next songs": "次の曲も自動翻訳", "Clear local music": "ローカル音楽を消去",
    "Change the current filters or rescan your folders.": "現在のフィルターを変更するか、フォルダーを再スキャンしてください。",
    "No local music yet": "ローカル音楽はまだありません", "Add a folder to build your local music library.": "フォルダーを追加してローカル音楽ライブラリを作成します。"
  },
  ko: {
    "No results found.":"검색 결과가 없습니다.", "No results match these filters.":"이 필터에 맞는 결과가 없습니다.",
    "Top":"전체", "Songs":"노래", "Song":"노래", "{count} results":"결과 {count}개",
    "Unfollow":"팔로우 취소", "{count} tracks":"{count}곡", "{count} downloaded":"다운로드한 곡 {count}개", "{count} sections":"섹션 {count}개", "{count} related artists":"관련 아티스트 {count}명",
    "Finding the most replayed part...":"가장 많이 재생된 구간을 찾는 중…", "No replay heatmap is available for this song.":"이 곡에는 재생 히트맵이 없습니다.", "Playing the most replayed part.":"가장 많이 재생된 구간을 재생 중입니다.", "Could not find the best part. Check your connection and retry.":"하이라이트를 찾지 못했습니다. 연결을 확인하고 다시 시도하세요.",
    "Could not load this artist. Check your connection and retry.": "아티스트를 불러오지 못했습니다. 연결을 확인하고 다시 시도하세요.", "Search failed. Check your connection and retry.": "검색하지 못했습니다. 연결을 확인하고 다시 시도하세요.", "{count} results: {query}": "'{query}' 검색 결과: {count}개", "Checking follow state": "팔로우 상태 확인 중", "Following": "팔로우 중", "Unfollowing": "팔로우 취소 중",
    "Use the official web player if direct audio fails; the site may require verification.": "직접 재생에 실패하면 공식 웹 플레이어를 사용할 수 있습니다. 사이트에서 인증을 요구할 수 있습니다.",
    "Best part": "하이라이트",
    "Play from the beginning": "처음부터 재생",
    "Autoplay recommendations":"대기열 종료 후 추천곡 재생",
    Spotify: "Spotify", Replay: "감상 회고", "Other versions": "다른 버전",
    "Back to artist": "아티스트 페이지로 돌아가기",
    Play: "재생", Pause: "일시중지", Search: "검색", Copy: "복사", Share: "공유",
    Translate: "번역", Romanize: "로마자", Duet: "듀엣", Timeline: "타임라인",
    More: "더보기", Reload: "다시 불러오기", Reset: "초기화", Sync: "동기화", Find: "찾기",
    Use: "사용", Preview: "미리보기", Close: "닫기", Save: "저장", Delete: "삭제",
    Rename: "이름 바꾸기", Refresh: "새로고침", Back: "뒤로", Next: "다음",
    Previous: "이전", Shuffle: "셔플", Follow: "팔로우", Radio: "라디오",
    Import: "가져오기", Export: "내보내기", All: "전체", Recent: "최근",
    Artists: "아티스트", Albums: "앨범", Podcasts: "팟캐스트", Settings: "설정",
    Lyrics: "가사", Queue: "대기열", General: "일반", Playback: "재생",
    Storage: "저장공간", "Timing adjustment": "타이밍 조정",
    "Auto translate next songs": "다음 곡 자동 번역", "Clear local music": "로컬 음악 지우기",
    "Change the current filters or rescan your folders.": "현재 필터를 변경하거나 폴더를 다시 스캔하세요.",
    "No local music yet": "아직 로컬 음악이 없습니다", "Add a folder to build your local music library.": "폴더를 추가하여 로컬 음악 라이브러리를 만드세요."
  }
};

function protectNames(text) {
  const names = [];
  let protectedText = text;
  for (const name of protectedNames) {
    if (!protectedText.toLowerCase().includes(name.toLowerCase())) continue;
    const token = `ZXQAURALANE${names.length}QXZ`;
    names.push(name);
    protectedText = protectedText.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), token);
  }
  return { protectedText, names };
}

function restoreNames(text, names) {
  let restored = String(text || "");
  names.forEach((name, index) => {
    restored = restored.replace(new RegExp(`ZXQAURALANE${index}QXZ`, "gi"), name);
  });
  return restored;
}

async function translateBatch(values, target) {
  const protectedValues = values.map(protectNames);
  const query = protectedValues.map((item) => item.protectedText).join(separator);
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(query)}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Translation request failed (${response.status})`);
  const data = await response.json();
  const translated = (data?.[0] || []).map((part) => part?.[0] || "").join("");
  const parts = translated.split(/<<<AURALANE_I18N_SPLIT_7F3A>>>/).map((part) => part.trim());
  if (parts.length !== values.length) throw new Error(`Translation batch split mismatch: ${parts.length}/${values.length}`);
  return parts.map((part, index) => restoreNames(part, protectedValues[index].names));
}

function batches(values, maxCharacters = 1200) {
  const result = [];
  let current = [];
  let length = 0;
  for (const value of values) {
    if (current.length && length + value.length + separator.length > maxCharacters) {
      result.push(current);
      current = [];
      length = 0;
    }
    current.push(value);
    length += value.length + separator.length;
  }
  if (current.length) result.push(current);
  return result;
}

async function main() {
  const playerCopy={
    "Video":["Video","Video","Video","Video"],
    "Customize Home":["自訂首頁","自定义首页","ホームを編集","홈 맞춤설정"],
    "Show Best part on artwork":["在封面顯示精華片段","在封面显示精彩片段","カバーにハイライトを表示","커버에 하이라이트 표시"],
    "Prefer word-synced video lyrics":["Video 優先使用逐字歌詞","Video 优先使用逐字歌词","Video では単語同期の歌詞を優先","Video에서 단어별 동기화 가사 우선"],
    "More song actions":["更多歌曲操作","更多歌曲操作","曲のその他の操作","곡 추가 작업"],
    "MV audio":["MV 音源","MV 音源","MV 音源","MV 음원"],
    "Video quality":["影片畫質","视频画质","動画の画質","동영상 화질"],
    "Now playing":["正在播放","正在播放","再生中","지금 재생 중"]
    ,"Preparing transition…":["準備銜接…","准备衔接…","つなぎを準備中…","전환 준비 중…"]
    ,"Crossfade ready":["淡入淡出已就緒","淡入淡出已就绪","クロスフェード準備完了","크로스페이드 준비 완료"]
    ,"Automix DJ · Ready":["Automix DJ · 已就緒","Automix DJ · 已就绪","Automix DJ · 準備完了","Automix DJ · 준비 완료"]
    ,"Beat matching · Ready":["節拍同步 · 已就緒","节拍同步 · 已就绪","ビート同期 · 準備完了","비트 매칭 · 준비 완료"]
    ,"Video unavailable. Retry":["影片載入失敗，重試","视频加载失败，重试","動画を読み込めません。再試行","동영상을 불러오지 못했습니다. 다시 시도"]
    ,"Current playback quality":["目前實際畫質","当前实际画质","現在の再生画質","현재 재생 화질"]
    ,"Exit video fullscreen":["縮小影片","缩小视频","動画の全画面表示を終了","동영상 전체 화면 종료"]
    ,"MV audio unavailable. Retry or select Song.":["MV 音源暫時無法播放，請重試或切回歌曲。","MV 音源暂时无法播放，请重试或切回歌曲。","MV音源を再生できません。再試行するか曲に戻してください。","MV 음원을 재생할 수 없습니다. 다시 시도하거나 노래로 전환하세요."]
    ,"MV video unavailable; audio continues. Select MV again to retry.":["MV 影片暫時無法播放，音樂會繼續。請再選一次 MV 重試。","MV 视频暂时无法播放，音乐会继续。请再次选择 MV 重试。","MV動画を再生できません。音楽は続きます。MVを再選択して再試行してください。","MV 동영상을 재생할 수 없지만 음악은 계속됩니다. MV를 다시 선택하세요."]
    ,"No matching official MV was found. Song playback is unchanged.":["找不到相符的官方 MV，歌曲會繼續播放。","找不到匹配的官方 MV，歌曲会继续播放。","一致する公式MVが見つかりません。曲の再生は続きます。","일치하는 공식 MV가 없습니다. 노래 재생은 계속됩니다."]
    ,"MV lookup is temporarily unavailable. Please retry.":["暫時無法搜尋 MV，請重試。","暂时无法搜索 MV，请重试。","MVを検索できません。再試行してください。","MV를 검색할 수 없습니다. 다시 시도하세요."]
    ,"MV lookup timed out. Please retry.":["搜尋 MV 逾時，請重試。","搜索 MV 超时，请重试。","MV検索がタイムアウトしました。再試行してください。","MV 검색 시간이 초과되었습니다. 다시 시도하세요."]
    ,"Could not load more results. Check your connection and retry.":["無法載入更多結果，請檢查連線後重試。","无法加载更多结果，请检查连接后重试。","追加の結果を読み込めません。接続を確認して再試行してください。","추가 결과를 불러오지 못했습니다. 연결을 확인하고 다시 시도하세요."]
  };
  for(const [source,values]of Object.entries(playerCopy)){sources.add(source);["zh-TW","zh-CN","ja","ko"].forEach((language,index)=>{overrides[language][source]=values[index];});}
  const values = [...sources].sort((left, right) => left.localeCompare(right));
  let dictionaries = {};
  if (process.argv.includes("--incremental") && fs.existsSync(outputPath)) {
    const sandbox = { window: {} };
    require("node:vm").runInNewContext(fs.readFileSync(outputPath, "utf8"), sandbox);
    dictionaries = sandbox.window.AURALANE_COMPONENT_I18N || {};
  }
  dictionaries.en = { ...dictionaries.en, ...Object.fromEntries(values.map((value) => [value, value])) };
  for (const [language, target] of Object.entries(languageTargets)) {
    const dictionary = dictionaries[language] || {};
    for (const source of values) if (overrides[language]?.[source]) dictionary[source] = overrides[language][source];
    for (const name of protectedNames) if (sources.has(name)) dictionary[name] = name;
    for (const batch of batches(values.filter((value) => !dictionary[value]))) {
      const translated = await translateBatch(batch, target);
      batch.forEach((source, index) => {
        dictionary[source] = overrides[language]?.[source] || translated[index] || source;
      });
    }
    dictionaries[language] = dictionary;
  }
  const output = [
    "/* Generated by scripts/generate-i18n.js. Do not edit by hand. */",
    `window.AURALANE_COMPONENT_I18N = ${JSON.stringify(dictionaries, null, 2)};`,
    ""
  ].join("\n");
  fs.writeFileSync(outputPath, output, "utf8");
  console.log(`Generated ${values.length} interface strings for ${Object.keys(dictionaries).length} languages.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
