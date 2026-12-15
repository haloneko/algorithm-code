const imageBaseUrl = "https://raw.githubusercontent.com/haloneko/algorithm-code/refs/heads/images-1/docs/images/";

const examples = {
  "graph-walk": {
    title: "图算法可视化",
    caption: "图与变量一起变化", width: 1261, height: 714,
    alt: "代码与邻接表图并排，u 和 v 指向当前边，顶点颜色表示处理状态",
  },
  grid: {
    title: "动态规划表",
    caption: "4 × 5 的网格，35 种走法", width: 1136, height: 666,
    alt: "动态规划二维表逐格更新，当前行列被高亮，右下角最终为 35",
  },
  "inline-values": {
    title: "逐行变量值",
    caption: "每次赋值，都有迹可查", width: 1087, height: 576,
    alt: "单步执行 Python，score 的四次赋值依次显示 10、15、30、27",
  },
  template: { title: "代码模板", width: 945, height: 701, alt: "输入 !cpp 展开 C++ 模板，在 solve 函数内写入读入语句" },
  rename: { title: "变量重命名", width: 980, height: 595, alt: "预览 ans 到 total 的三处修改，其他函数中的同名变量保持不变" },
  acm: { title: "批量运行样例", width: 1043, height: 767, alt: "求和程序运行两组输入，全部通过" },
  "graph-debug": { title: "调试失败样例", width: 1218, height: 695, alt: "在图中发现两条错误地指向顶点 0 的边" },
  samples: { title: "修复后重新验证", width: 1102, height: 783, alt: "修正一行，核心模式的样例通过数从 1/2 变为 2/2" },
};

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const dialog = document.querySelector(".lightbox");
const heroDemo = document.querySelector(".featured");
const announcement = document.querySelector("#announcement");

function setPlaying(media, playing) {
  const id = media.dataset.demo;
  const image = media.querySelector("img");
  const next = imageBaseUrl + id + (playing ? ".gif" : ".webp");
  if (image.getAttribute("src") !== next) image.src = next;
  media.dataset.playing = String(playing);
  const toggle = media.querySelector(".play-toggle");
  toggle.setAttribute("aria-pressed", String(playing));
  toggle.innerHTML = playing ? '停止演示 <span aria-hidden="true">■</span>' : '播放演示 <span aria-hidden="true">▶</span>';
  toggle.setAttribute("aria-label", (playing ? "停止" : "播放") + examples[id].title + "演示");
}

function stopAll(except) {
  document.querySelectorAll('.demo[data-playing="true"]').forEach(media => {
    if (media !== except) setPlaying(media, false);
  });
}

function changeDemo(media, id) {
  const item = examples[id];
  media.dataset.demo = id;
  const image = media.querySelector("img");
  image.width = item.width;
  image.height = item.height;
  image.alt = item.alt;
  const link = media.querySelector("a");
  if (link) {
    link.href = imageBaseUrl + id + ".gif";
    link.setAttribute("aria-label", "放大" + item.title + "演示");
  }
  setPlaying(media, false);
}

document.querySelectorAll(".demo").forEach(media => {
  media.querySelector(".play-toggle").addEventListener("click", () => {
    const playing = media.dataset.playing !== "true";
    if (playing) stopAll(media);
    setPlaying(media, playing);
  });
  const link = media.querySelector(".media-open");
  link?.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    stopAll();
    const id = media.dataset.demo;
    const enlarged = dialog.querySelector(".demo");
    changeDemo(enlarged, id);
    document.querySelector("#lightbox-title").textContent = examples[id].title;
    dialog.showModal();
    document.body.style.overflow = "hidden";
    setPlaying(enlarged, !reducedMotion.matches);
  });
});

const tabs = [...document.querySelectorAll('[role="tab"]')];
const featureDescriptions = [...document.querySelectorAll("[data-feature]")];
function selectTab(tab) {
  for (const current of tabs) {
    current.setAttribute("aria-selected", String(current === tab));
    current.tabIndex = current === tab ? 0 : -1;
  }
  const id = tab.dataset.demo, item = examples[id];
  stopAll();
  changeDemo(heroDemo, id);
  document.querySelector("#feature-panel").setAttribute("aria-labelledby", tab.id);
  for (const description of featureDescriptions) {
    description.hidden = description.dataset.feature !== id;
  }
  heroDemo.querySelector(".demo-caption").textContent = item.caption;
  setPlaying(heroDemo, !reducedMotion.matches);
}
tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", event => {
    let next;
    if (event.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
    if (event.key === "ArrowLeft") next = tabs[(index + tabs.length - 1) % tabs.length];
    if (event.key === "Home") next = tabs[0];
    if (event.key === "End") next = tabs[tabs.length - 1];
    if (!next) return;
    event.preventDefault();
    selectTab(next);
    next.focus();
  });
});

dialog.querySelector(".close-lightbox").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", event => {
  if (event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
});
dialog.addEventListener("close", () => {
  setPlaying(dialog.querySelector(".demo"), false);
  document.body.style.overflow = "";
});

const visibility = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting && entry.target.dataset.playing === "true") {
      setPlaying(entry.target, false);
    }
  }
}, { threshold: 0 });
document.querySelectorAll("main .demo").forEach(media => visibility.observe(media));
document.addEventListener("visibilitychange", () => { if (document.hidden) stopAll(); });
reducedMotion.addEventListener("change", event => { if (event.matches) stopAll(); });

const copy = document.querySelector("#copy-commands");
let resetCopy;
copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText("npm ci\nnpm run tauri dev");
    copy.textContent = "已复制 ✓";
    announcement.textContent = "两行启动命令已复制到剪贴板";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".terminal pre"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copy.textContent = "请手动复制";
    announcement.textContent = "无法自动复制，请选中命令复制，并省略行首的美元符号";
  }
  window.clearTimeout(resetCopy);
  resetCopy = window.setTimeout(() => { copy.textContent = "复制命令"; }, 2200);
});

// Start only the main demo. Other GIFs are fetched when requested.
setPlaying(heroDemo, !reducedMotion.matches);
