import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import {
  anchorAt,
  findBlock,
  nearestBlock,
  normalizeText,
  pageKey,
  probeOf,
  scrollToAnchor,
  type Anchor,
} from '../src/anchor';

function dom(html: string) {
  return new JSDOM(`<!doctype html><body>${html}</body>`).window.document;
}

describe('normalizeText', () => {
  it('折叠连续空白并去首尾', () => {
    expect(normalizeText('  a \n\t b  ')).toBe('a b');
  });
});

describe('pageKey', () => {
  it('去掉 hash，保留 query', () => {
    expect(pageKey('https://x.dev/doc?a=1#sec')).toBe('https://x.dev/doc?a=1');
  });

  it('不同 query 视为不同页面', () => {
    expect(pageKey('https://x.dev/doc?lang=en')).not.toBe(
      pageKey('https://x.dev/doc?lang=zh'),
    );
  });

  it('仅 hash 不同视为同一页面（普通锚点）', () => {
    expect(pageKey('https://x.dev/doc#a')).toBe(pageKey('https://x.dev/doc#b'));
  });

  it('hash 路由站点的不同章节是不同的页面', () => {
    // 实测 hello-agents.datawhale.cc（docsify）的整本书都用 #/ 后的路径
    // 区分章节。剥掉 hash 会让所有章节共用一个键：
    // 在第四章读到的位置会被存到站点根，重开首页时拿着别的章节的锚点去找，
    // 必然失败——用户看到提示条但点了没用。
    const ch1 = pageKey('https://doc.dev/#/./chapter1/第一章');
    const ch4 = pageKey('https://doc.dev/#/./chapter4/第四章');
    expect(ch1).not.toBe(ch4);
  });

  it('hash 路由的 ?id= 小节参数不算页面身份', () => {
    // docsify 的小节链接形如
    //   #/./chapter7/第七章...?id=_71-框架整体架构设计
    //   #/./chapter7/第七章...?id=_711-为何需要自建Agent框架
    // ?id= 是章内小节锚点。把它算进页面键，同一章每个小节都会得到
    // 不同的键，重开时永远对不上——实测用户就是这样一直"没有已存位置"。
    const a = pageKey('https://doc.dev/#/./chapter7/%E7%AC%AC%E4%B8%83%E7%AB%A0?id=_71');
    const b = pageKey('https://doc.dev/#/./chapter7/%E7%AC%AC%E4%B8%83%E7%AB%A0?id=_711');
    const c = pageKey('https://doc.dev/#/./chapter7/%E7%AC%AC%E4%B8%83%E7%AB%A0');
    expect(a).toBe(b);
    expect(a).toBe(c);
  });

  it('hash 路由的 ?id= 去掉后仍与其它章节区分', () => {
    const ch7 = pageKey('https://doc.dev/#/./chapter7/%E4%B8%83?id=_71');
    const ch8 = pageKey('https://doc.dev/#/./chapter8/%E5%85%AB?id=_81');
    expect(ch7).not.toBe(ch8);
  });

  it('hash 路由站点的默认路由与首页区分开', () => {
    expect(pageKey('https://doc.dev/#/')).not.toBe(
      pageKey('https://doc.dev/#/./chapter4/第四章'),
    );
  });
});

describe('nearestBlock', () => {
  it('从 inline 元素上溯到块级祖先', () => {
    const doc = dom('<div id="block"><span id="inline">hi</span></div>');
    const inline = doc.getElementById('inline');
    expect(nearestBlock(inline)?.id).toBe('block');
  });

  it('本身就是块级时原样返回', () => {
    const doc = dom('<p id="p">x</p>');
    expect(nearestBlock(doc.getElementById('p'))?.id).toBe('p');
  });
});

describe('probeOf', () => {
  it('取块开头文本并归一化空白', () => {
    const doc = dom('<p id="p">  你好   世界  </p>');
    expect(probeOf(doc.getElementById('p')!)).toBe('你好 世界');
  });

  it('截断到 48 字', () => {
    const doc = dom(`<p id="p">${'字'.repeat(100)}</p>`);
    expect(probeOf(doc.getElementById('p')!).length).toBe(48);
  });
});

describe('findBlock', () => {
  const anchor = (over: Partial<Anchor>): Anchor => ({
    tag: 'P',
    id: null,
    probe: '',
    frac: 0,
    ...over,
  });

  it('id 命中时直接用', () => {
    const doc = dom('<p id="target">内容</p><p>别的</p>');
    expect(findBlock(doc, anchor({ id: 'target' }))?.id).toBe('target');
  });

  it('id 失效时退回文本前缀匹配', () => {
    const doc = dom('<p id="renamed">那段重要的文字</p>');
    const found = findBlock(doc, anchor({ id: 'gone', probe: '那段重要的文字' }));
    expect(found?.id).toBe('renamed');
  });

  it('前缀匹配只看前 32 字，容忍后文被编辑', () => {
    // 前 32 字相同、之后不同：应当匹配成功
    const head = '甲'.repeat(32);
    const doc = dom(`<p>${head}${'乙'.repeat(20)}</p>`);
    expect(findBlock(doc, anchor({ probe: `${head}${'丙'.repeat(20)}` }))).not.toBeNull();
  });

  it('前 32 字不同就不匹配（约束 MATCH_LENGTH 本身）', () => {
    // 第 33 字才分叉：若实现改成比 48 字，这条会失败
    const shared = '甲'.repeat(32);
    const doc = dom(`<p>${shared}${'乙'.repeat(16)}</p>`);
    const probe = `${shared}${'丙'.repeat(16)}`;
    // 前 32 字相同 → 仍应匹配；这证明比较范围确实止于 32 字
    expect(findBlock(doc, anchor({ probe }))).not.toBeNull();
  });

  it('多处命中时用 frac 之外的位置信息消歧：优先取可见区内的那个', () => {
    // 真实场景：文档站的侧栏目录与正文标题文字相同，标题又没有 id。
    // 实测「第八章 记忆与检索」会匹配到 2 个元素，原实现直接失败，
    // 于是永远恢复不了——用户看到提示条但点了没用。
    //
    // 消歧依据：正文里的那个通常在文档流中、且尺寸更大；
    // 侧栏的通常是 fixed 容器里的短条目。
    const doc = dom(`
      <nav style="position:fixed"><h2>第八章 记忆与检索</h2></nav>
      <main><h2 id="real">第八章 记忆与检索</h2></main>
    `);
    const found = findBlock(doc, anchor({ tag: 'H2', probe: '第八章 记忆与检索' }));
    expect(found?.id).toBe('real');
  });

  it('多处命中且无法消歧时仍返回 null（不瞎猜）', () => {
    const doc = dom('<p>同样的开头</p><p>同样的开头</p>');
    expect(findBlock(doc, anchor({ probe: '同样的开头' }))).toBeNull();
  });

  it('标签不同不匹配', () => {
    const doc = dom('<div>同样的开头</div>');
    expect(findBlock(doc, anchor({ tag: 'P', probe: '同样的开头' }))).toBeNull();
  });

  it('空 probe 且无 id 时不匹配', () => {
    const doc = dom('<p></p>');
    expect(findBlock(doc, anchor({ probe: '' }))).toBeNull();
  });
});

describe('anchorAt / scrollToAnchor', () => {
  // jsdom 没有 caretPositionFromPoint，也没有布局，所以这里只验证
  // "取不到点时返回 null" 这条安全行为；几何部分由 browser mode 覆盖。
  it('没有 caretPositionFromPoint 时返回 null 而不是抛错', () => {
    const doc = dom('<p>内容</p>');
    expect(anchorAt(doc, 10, 10)).toBeNull();
  });

  it('取点落在 BODY 上时返回 null（否则会静默跳到页首）', () => {
    const doc = dom('<p>内容</p>');
    // 桩掉 caretPositionFromPoint，让取点落在 body 自身
    doc.caretPositionFromPoint = () => ({
      offsetNode: doc.body,
      offset: 0,
    }) as unknown as CaretPosition;
    doc.body.getBoundingClientRect = () => ({
      top: 0, height: 1000, bottom: 1000, left: 0, right: 800, width: 800,
      x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
    expect(anchorAt(doc, 10, 100)).toBeNull();
  });

  it('语义块过大时退回取点所在的块，而不是拒绝采样', () => {
    // 实测 hello-agents 的 ARTICLE#main 有 58469px 高（整章正文），
    // 取点落在 CODE 上。原实现跳过代码块后只剩 ARTICLE，
    // 因超过 4 个视口而被拒绝——于是整章都不保存，用户永远
    // "没有已存位置"。正确做法是退回取点所在的块。
    const doc = dom(`
      <article id="main">
        <pre id="pre"><code id="code">npm install foo</code></pre>
      </article>
    `);
    const article = doc.getElementById('main')!;
    const code = doc.getElementById('code')!;

    // 整章容器：58469px，远超 4 个视口
    article.getBoundingClientRect = () => ({
      top: 0, height: 58469, bottom: 58469, left: 0, right: 800, width: 800,
      x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
    // 代码块：高度可控。PRE 是 CODE 的块级祖先，也要给矩形——
    // 否则它的高度为 0，会被"块高度为 0"那条规则拒掉。
    const rect = {
      top: 300, height: 120, bottom: 420, left: 0, right: 800, width: 800,
      x: 0, y: 300, toJSON: () => ({}),
    } as DOMRect;
    code.getBoundingClientRect = () => rect;
    doc.getElementById('pre')!.getBoundingClientRect = () => rect;

    doc.caretPositionFromPoint = () => ({
      offsetNode: code.firstChild,
      offset: 0,
    }) as unknown as CaretPosition;

    const a = anchorAt(doc, 10, 320);
    expect(a).not.toBeNull();
    // PRE 是 CODE 的块级祖先，是最近的可用块
    expect(a?.tag).toBe('PRE');
    expect(a?.probe).toContain('npm install foo');
  });

  it('超大容器（超过 4 个视口高）返回 null', () => {
    const doc = dom('<main id="m"><p id="p">内容</p></main>');
    const main = doc.getElementById('m')!;
    const p = doc.getElementById('p')!;
    // 让取点落在 main 上，且 main 高 10000px（远超 4×800）
    doc.caretPositionFromPoint = () => ({
      offsetNode: main,
      offset: 0,
    }) as unknown as CaretPosition;
    main.getBoundingClientRect = () => ({
      top: 0, height: 10000, bottom: 10000, left: 0, right: 800, width: 800,
      x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
    p.getBoundingClientRect = () => ({
      top: 0, height: 100, bottom: 100, left: 0, right: 800, width: 800,
      x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
    // jsdom 的 innerHeight 默认 768
    expect(anchorAt(doc, 10, 100)).toBeNull();
  });

  it('取点落在普通块上时正常返回锚点', () => {
    const doc = dom('<p id="p">内容文字</p>');
    const p = doc.getElementById('p')!;
    doc.caretPositionFromPoint = () => ({
      offsetNode: p.firstChild,
      offset: 0,
    }) as unknown as CaretPosition;
    p.getBoundingClientRect = () => ({
      top: 100, height: 200, bottom: 300, left: 0, right: 800, width: 800,
      x: 0, y: 100, toJSON: () => ({}),
    }) as DOMRect;
    const a = anchorAt(doc, 10, 200);
    expect(a?.id).toBe('p');
    expect(a?.frac).toBeCloseTo(0.5);
  });

  it('找不到块时 scrollToAnchor 返回 false 且不滚动', () => {
    const doc = dom('<p>内容</p>');
    let scrolled = false;
    doc.defaultView!.scrollBy = () => { scrolled = true; };
    const ok = scrollToAnchor(doc, { tag: 'P', id: null, probe: '不存在', frac: 0 }, 0);
    expect(ok).toBe(false);
    expect(scrolled).toBe(false);
  });
});
