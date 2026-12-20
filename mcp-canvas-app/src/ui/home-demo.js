/**
 * 独立预览（没有接上宿主）时的示范主题匣与技能清单。
 * 返回体与 app_list_workspace_overview 完全对齐：
 * 5 只主题匣 + 1 只黑砚台 SKILL 匣 + 1 个新建槽 = 7 个槽位，正好把 3×2 网格顶到第 2 页。
 *
 * 第 2 页的标本要能读出内容，所以每张卡都自带 why / how / boundary；
 * 还在想的那几张只给画布路径与一句草稿摘要，点开就直接进第 3 页。
 */

const now = Date.now();
const hoursAgo = (h) => now - h * 3600 * 1000;

function titleOf(no, name) {
  return `${no} · ${name}`;
}

/**
 * 一只主题匣：按标本清单生成 items、封存数与待破数。
 * 同一个 stem 只出一条：已封存的卡把同名画布写进 pairedCanvasPath，不再单列一条画布。
 * 每条都带 status / sealed 与连续流水号，与服务端 app_list_workspace_overview 的返回体完全对齐。
 */
function box(folderId, specs, latestTitle) {
  const items = [];
  for (const spec of specs) {
    const title = titleOf(spec.no, spec.name);
    const base = {
      title,
      mtimeMs: hoursAgo(spec.hours),
      serial: String(spec.no),
      serialNumber: Number(spec.no),
    };
    if (spec.kind === "card") {
      const cardPath = `${folderId}/${title}.card.md`;
      const canvasPath = `${folderId}/${title}.canvas`;
      items.push({
        ...base,
        kind: "card",
        path: cardPath,
        whatSolved: spec.why,
        howTo: spec.how,
        boundary: spec.boundary,
        archivedAt: new Date(hoursAgo(spec.hours)).toISOString(),
        tags: spec.tags || [],
        status: "sealed",
        sealed: true,
        draftSummary: spec.draft || "",
        pairedCanvasPath: spec.pair ? canvasPath : "",
      });
    } else {
      items.push({
        ...base,
        kind: "canvas",
        path: `${folderId}/${title}.canvas`,
        draftSummary: spec.draft || "",
        status: "draft",
        sealed: false,
        pairedCanvasPath: `${folderId}/${title}.canvas`,
        archivedCardPath: "",
      });
    }
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return {
    folderId,
    title: folderId,
    sealedCount: items.filter((item) => item.sealed === true).length,
    activeCount: items.filter((item) => !item.sealed).length,
    latestCardTitle: latestTitle || (items.length ? items[0].title : ""),
    items,
  };
}

export const DEMO_OVERVIEW = {
  vaultDir: "（独立预览：尚未接上工作区）",
  folders: [
    box("CSS 布局排查", [
      {
        no: "01", name: "清除浮动那一步", kind: "canvas", hours: 60,
        draft: "父盒高度塌成 0：子元素全浮动，父盒只剩一条线。先写清谁撑着谁。",
      },
      {
        no: "02", name: "卡片贴不到底", kind: "canvas", hours: 40,
        draft: "卡片底边总差 12px：父容器有内边距，height:100% 只算内容区。",
      },
      {
        no: "03", name: "三栏卡在第二行", kind: "canvas", hours: 5,
        draft: "三个 33.33% 再加上间距就超过 100%，第三栏被挤到下一行。",
      },
      {
        no: "04", name: "绝对定位跑出父盒", kind: "card", hours: 26, pair: true,
        tags: ["position", "定位"],
        why: "绝对定位的子卡是按窗口定位的，不是按父盒。父盒一挪，它就跟着飞出去，怎么调都对不齐。",
        how: "先给父盒写 position: relative，把定位基准收回父盒；再用 top 与 left 算相对父盒的偏移；最后量一遍右边缘有没有被父盒裁掉。",
        boundary: "父盒自己带 transform 时定位基准会变；父盒被 flex 压扁过，偏移还得按实际尺寸重算。",
        draft: "父盒忘了写 relative，子卡直接按窗口左上角定位。",
      },
      {
        no: "05", name: "子元素撑破父盒", kind: "card", hours: 70,
        tags: ["flex", "溢出"],
        why: "父盒宽是定死的，子元素内容一长就顶出去，右边被裁掉一截，滚动条也不出来。",
        how: "先给 flex 子项补 min-width: 0 允许它收缩；再给长文本补 overflow-wrap: anywhere；最后在浏览器里量父盒宽和子项宽差在哪。",
        boundary: "表格和 pre 代码块不吃 min-width: 0；图片要单独写 max-width: 100%，不然照旧顶破。",
      },
      {
        no: "06", name: "flex 撑不满高", kind: "card", hours: 2, pair: true,
        tags: ["flex", "高度"],
        why: "外层写了 height: 100%，里面那张卡还是矮一截，底部空出一条底色，看着像没铺满。",
        how: "先把父级高度追成能算出来的确定值（一路追到 html、body），再给子项 flex: 1；最后确认 align-items 不是 center 把子项按内容高度收住了。",
        boundary: "父级高度是 auto 时 flex: 1 没有参照；grid 布局下要换成 1fr，照搬 flex 那套不起作用。",
        draft: "先记了三条怀疑：父级没高度、align-items 压住、子项撑不开。",
      },
      {
        no: "07", name: "居中总差一像素", kind: "card", hours: 34,
        tags: ["居中", "边框"],
        why: "同一条轴线上的两张卡，左边那张永远偏 1px，缩放到 90% 之后更明显。",
        how: "先怀疑边框：1px 边框在 content-box 下会加宽；补齐 box-sizing: border-box，再用 transform 平移做居中，别靠负 margin 猜。",
        boundary: "图片和 SVG 有自己的宽高比，居中要单独算；容器宽度是奇数时，那 0.5px 本来就分不匀。",
      },
      {
        no: "08", name: "移动端横向溢出", kind: "canvas", hours: 12,
        draft: "手机上一横滑就露出白边：先找出到底是谁比视口宽。",
      },
    ], "06 · flex 撑不满高"),

    box("数据库连接池", [
      {
        no: "01", name: "连接为什么不回收", kind: "card", hours: 8, pair: true,
        tags: ["连接池", "回收"],
        why: "接口跑几十次之后连接数只涨不落，最后整池被借空，新请求全部排队等超时。",
        how: "先在归还处打一行日志，确认每次借出都有对应归还；再查异常分支里是不是 return 之前就抛了错；最后把超时时间调短复现一次。",
        boundary: "连接被长事务占着属于正常占用，不是泄漏；只适用于自己管连接的那一层，框架自动回收时要另算。",
        draft: "怀疑异常分支没走到归还那一步。",
      },
      {
        no: "02", name: "事务里再借一次", kind: "canvas", hours: 14,
        draft: "同一个事务里又去池里借了一条连接，两条锁着同一行，谁都等不到。",
      },
      {
        no: "03", name: "最小连接数定几", kind: "card", hours: 70,
        tags: ["容量", "参数"],
        why: "最小连接数拍得太高，本机数据库直接顶到上限；拍得太低，第一个请求就要等建连。",
        how: "先按真实并发量估：一个请求占连接多久、每秒来几个；再把最小连接数定成稳态并发的一半，留出建连时间。",
        boundary: "只适用于单实例部署；多实例时每个实例各开一份，总量要按实例数乘回去。",
      },
      {
        no: "04", name: "连接池打满之后", kind: "card", hours: 96,
        tags: ["排队", "降级"],
        why: "池一满，接口就整片卡住，前端转圈到超时，用户只知道「点了没反应」。",
        how: "先给取连接这一步设一个短超时，超时就返回明确的忙而不是干等；再把慢查询单独记一条日志，看看是谁占着不放。",
        boundary: "只看单机单池；主从切换期间连接会整批失效，这套判断要重来一遍。",
      },
    ], "01 · 连接为什么不回收"),

    box("网页实训 Debug", [
      {
        no: "01", name: "样式全没生效", kind: "card", hours: 48, pair: true,
        tags: ["CSS", "缓存"],
        why: "改完样式刷新页面一点变化都没有，以为是选择器写错，其实是浏览器拿着旧文件不放。",
        how: "先在浏览器里打开样式文件确认内容是不是新的；再强制刷新一次；最后在链接后面加一个版本参数，确认换文件就能生效。",
        boundary: "只解释静态文件被缓存这一种；样式被别的规则覆盖时，要在元素面板里看是哪条赢了。",
        draft: "先确认了文件路径没写错。",
      },
      {
        no: "02", name: "图片路径 404", kind: "canvas", hours: 22,
        draft: "页面里图片全裂：路径写的是相对路径，页面挪一层就全错。",
      },
      {
        no: "03", name: "表单提交后空白页", kind: "canvas", hours: 4,
        draft: "点提交整页变白：表单默认行为把页面带走了，脚本没来得及拦。",
      },
      {
        no: "04", name: "控制台那条红字", kind: "card", hours: 80,
        tags: ["报错", "定位"],
        why: "控制台一直飘一条红字，页面看着还能用，但某个按钮就是点了没反应。",
        how: "先把红字整条读完，看清是哪个文件第几行；再点一次那个按钮，确认是不是同一条；最后把那一行的变量打印出来。",
        boundary: "只适用于脚本自己抛的错；跨域和网络错误要在网络面板里看，控制台只说结果。",
      },
    ], "03 · 表单提交后空白页"),

    box("一人公司选题池", [
      {
        no: "01", name: "谁真的会为它掏钱", kind: "card", hours: 30, pair: true,
        tags: ["需求", "付费"],
        why: "自己想做的功能很多，但说不清到底谁会在什么场景下掏出钱，做着做着就没底。",
        how: "先写一句「谁、在什么时候、为了什么、愿意付多少」；再去找三个真实的人问同一句；最后只留一个人愿意当场付定金的方向。",
        boundary: "只适用于小额工具类；需要走采购流程的客户，一句话问不出真需求。",
        draft: "先列了五个可能付钱的人，一个都还没问。",
      },
      {
        no: "02", name: "先卖再做还是先做再卖", kind: "canvas", hours: 6,
        draft: "先做三个月再上架，风险是全做完才发现没人要。",
      },
      {
        no: "03", name: "一次只验证一个假设", kind: "canvas", hours: 52,
        draft: "同时改价格、改文案、改渠道，最后不知道是哪一个起了作用。",
      },
      {
        no: "04", name: "定价先写一句话", kind: "card", hours: 88,
        tags: ["定价", "表达"],
        why: "价格表写得很细，客户看完还是问「这到底能帮我干什么」。",
        how: "先把价格压成一句话：帮谁省下多少时间或多少钱；再把这句话放在价格上面；最后删掉所有自己才看得懂的参数。",
        boundary: "适用于个人服务与小工具；大额采购要走比价流程，一句话讲不清就得配材料。",
      },
    ], "01 · 谁真的会为它掏钱"),

    box("Agent 工程化", [
      {
        no: "01", name: "上下文压缩前先回流", kind: "card", hours: 3, pair: true,
        tags: ["上下文", "回流"],
        why: "长任务一旦被压缩，前几轮定下的规矩就跟着摘要一起糊掉，后面又开始凭感觉猜。",
        how: "压缩前先把这一轮的硬规矩、已定决策、环境事实写成一份待确认的种子文件；压缩后先读种子再动手，不凭摘要重猜。",
        boundary: "只对会跨多轮的长任务有效；一次就能问完的小任务，写种子反而是负担。",
        draft: "先记下三条不肯让的规矩。",
      },
      {
        no: "02", name: "单轮五张卡的硬闸", kind: "canvas", hours: 12,
        draft: "AI 一轮铺二十张卡，人根本读不完，也没法逐张判断。",
      },
      {
        no: "03", name: "工具调用失败怎么退", kind: "card", hours: 66,
        tags: ["工具", "重试"],
        why: "工具一报错，整条链路就停在那儿，人只能自己重来一遍。",
        how: "先把失败分成能重试和不能重试两类；能重试的退避几次，不能重试的立刻把原因交回给人；最后把失败原文留在日志里。",
        boundary: "适用于读操作与幂等写；不幂等的写入重试前必须先去确认上一次到底成没成。",
      },
      {
        no: "04", name: "记忆写在哪一层", kind: "card", hours: 120,
        tags: ["记忆", "分层"],
        why: "什么偏好都往记忆里塞，越塞越乱，真正要紧的那条反而被淹掉。",
        how: "只把跨任务稳定的偏好写进长期记忆；一次性的规则写进这一轮的种子；项目内的约定写进项目说明文件。",
        boundary: "只适用于单人自用；多人协作时记忆归属要按人分开，混在一起会互相污染。",
      },
    ], "01 · 上下文压缩前先回流"),
  ],
  skills: [
    {
      id: "skills/提问先行.skill.md",
      name: "提问先行",
      kind: "skill",
      path: "skills/提问先行.skill.md",
      summary: "先只放一张问题卡（problem）：谁卡住、卡在什么现象、做到什么程度算解决；写不清就不许往下铺卡。",
      mtimeMs: hoursAgo(20),
    },
    {
      id: "skills/截图并排比对.skill.md",
      name: "截图并排比对",
      kind: "skill",
      path: "skills/截图并排比对.skill.md",
      summary: "先写下事前预测，再去真跑一遍，把真实截图拖到预测旁边并排看：错在哪一行，自己说出来。",
      mtimeMs: hoursAgo(34),
    },
    {
      id: "skills/收口三问.skill.md",
      name: "收口三问",
      kind: "skill",
      path: "skills/收口三问.skill.md",
      summary: "解决什么、怎么做、什么情况下不管用；三栏必须本人手写，空着一栏就不许封存。",
      mtimeMs: hoursAgo(58),
    },
    {
      id: "skills/三栏笔记.layout.json",
      name: "三栏笔记",
      kind: "layout",
      path: "skills/三栏笔记.layout.json",
      summary: "布局模板：问题卡左、主线中、边界右的三栏骨架，起手后再按真实问题自己挪。",
      mtimeMs: hoursAgo(72),
    },
  ],
};

/**
 * 独立预览里新建的主题匣先记在模块这一层：
 * 进第 3 页再回玄关，这一轮建的匣还在，不用等接上宿主。
 */
const extraFolders = [];

export function addDemoFolder(folder) {
  if (!folder || !folder.folderId) return;
  const rest = extraFolders.filter((item) => item.folderId !== folder.folderId);
  extraFolders.length = 0;
  extraFolders.push(folder, ...rest);
}

export function demoOverview() {
  return { ...DEMO_OVERVIEW, folders: [...extraFolders, ...DEMO_OVERVIEW.folders] };
}
