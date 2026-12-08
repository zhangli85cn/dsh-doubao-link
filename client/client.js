/**
 * dsh-doubao-link —— 浏览器侧：豆包用量行。
 *
 * 位置：`conversation.composer.dock`（输入框下方，和宿主自带的 activity / usage
 * 两个 pill 同一排）。
 *
 * 为什么只做「估算」：
 * - 实测 `doubao acp serve` 2.39.2 一整轮只发 `agent_message_chunk` +
 *   `available_commands_update`，没有 `usage_update`，`session/prompt` 的结果也只有
 *   `stopReason`；`doubao -p --json` 同样没有 token 字段（docs/LESSONS.md #38/#39）。
 * - 豆包 CLI 二进制里没有任何积分 / 额度查询接口或文案，所以**拿不到积分余额**。
 *   本行因此只显示宿主与本地都能拿到的量：本轮输出（按字符估）、上下文估算
 *   （宿主 token-meter 的 projectedTokens）、真实回合耗时；积分位置显示
 *   「未提供」，除非用户在插件配置里显式给了估算倍率。
 * - 不向宿主流 `usage` 块：那会被 token-meter 当成 provider 真实用量参与上下文
 *   压力与压缩决策，等于用估算污染真数据。
 *
 * 用 DSH 的 cordis client 约定：`window.__ModuleLoader__.load({ id, factory })`，
 * 末尾导出 apply / inject（不是 return 对象）。
 */

window.__ModuleLoader__.load({
  id: 'dsh-doubao-link',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const react = require('react');
    const h = react.createElement;

    /** CJK / 全角字符：豆包分词大约 1 字 ≈ 1 token。 */
    const CJK = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/;
    /** 拉丁字符的经验密度（与 DSH token-meter 的 4 字符/token 同口径）。 */
    const LATIN_CHARS_PER_TOKEN = 4;

    /**
     * 统计一段文本的 CJK / 非 CJK 字数。
     * @param {{ cjk: number, other: number }} acc 累加器
     * @param {unknown} text 待统计的文本
     */
    function countText(acc, text) {
      if (typeof text !== 'string' || text === '') return;
      for (const ch of text) {
        if (CJK.test(ch)) acc.cjk += 1;
        else acc.other += 1;
      }
    }

    /**
     * 把字数统计折成估算 token。
     * @param {{ cjk: number, other: number }} acc
     * @returns {number}
     */
    function tokensOf(acc) {
      return Math.round(acc.cjk + acc.other / LATIN_CHARS_PER_TOKEN);
    }

    /**
     * 把纯文本估成 token（测试与外部复用）。
     * @param {unknown} text
     * @returns {number}
     */
    function estimateTokens(text) {
      const acc = { cjk: 0, other: 0 };
      countText(acc, text);
      return tokensOf(acc);
    }

    /**
     * 汇总「最后一条 assistant 回复」这一轮的量。
     *
     * 只读 `legacy.nodes`（宿主公开的 ConversationNode 记录），字段形状见
     * `dsh-client-ui-conversation` 的 contract/records.ts：
     * assistant 节点带 turn / blocks / usage / time，user 节点没有 turn 字段，
     * 所以输入侧不按消息回推，直接用宿主的 contextPressure.projectedTokens。
     *
     * @param {ReadonlyArray<any> | undefined} nodes `useChat(s => s.legacy.nodes)`
     * @param {{ projectedTokens?: number, pressureTokens?: number, surfaceTokens?: number } | undefined} pressure `useProjection('contextPressure')`
     * @param {ReadonlyMap<number, { startTime: number, endTime?: number }> | undefined} timings `useChat(s => s.legacy.turnTimings)`
     * @param {number} now 用于算运行中回合的耗时
     */
    function summarize(nodes, pressure, timings, now) {
      if (!Array.isArray(nodes) || nodes.length === 0) return null;
      let turn = -1;
      for (const node of nodes) {
        if (node && node.kind === 'assistant' && Number.isFinite(node.turn) && node.turn > turn) turn = node.turn;
      }
      if (turn < 0) return null;
      const acc = { cjk: 0, other: 0 };
      for (const node of nodes) {
        if (!node || node.kind !== 'assistant' || node.turn !== turn) continue;
        for (const block of node.blocks || []) {
          if (!block) continue;
          if (block.kind === 'text' || block.kind === 'reasoning') countText(acc, block.text);
          else if (block.kind === 'tool-call') countText(acc, block.argsRaw);
        }
      }
      const outputTokens = tokensOf(acc);
      const outputChars = acc.cjk + acc.other;

      let contextTokens = null;
      if (pressure && typeof pressure.projectedTokens === 'number' && pressure.projectedTokens > 0) {
        contextTokens = pressure.projectedTokens;
      } else if (pressure && typeof pressure.pressureTokens === 'number' && pressure.pressureTokens > 0) {
        contextTokens = pressure.pressureTokens;
      } else if (pressure && typeof pressure.surfaceTokens === 'number' && pressure.surfaceTokens > 0) {
        contextTokens = pressure.surfaceTokens;
      }

      let elapsedMs = null;
      const timing = timings && typeof timings.get === 'function' ? timings.get(turn) : undefined;
      if (timing && typeof timing.startTime === 'number') {
        elapsedMs = Math.max(0, (typeof timing.endTime === 'number' ? timing.endTime : now) - timing.startTime);
      }

      return {
        turn,
        outputChars,
        outputTokens,
        contextTokens,
        elapsedMs,
        totalTokens: (contextTokens || 0) + outputTokens,
      };
    }

    /** 1.2k / 12k 这类紧凑写法。 */
    function formatTokens(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
      if (value < 1000) return String(Math.round(value));
      if (value < 10000) return `${(value / 1000).toFixed(1)}k`;
      return `${Math.round(value / 1000)}k`;
    }

    /** 12.3s / 2m10s。 */
    function formatDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
      if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
      const seconds = Math.round(ms / 1000);
      return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
    }

    /**
     * 读本插件自己的配置（configForms 的镜像快照）。
     * 拿不到时退回默认值，组件不会因此消失或抛错。
     * @param {any} scope 注册时注入的子作用域
     */
    function readConfig(scope) {
      const fallback = { showUsagePill: true, creditPerKToken: 0 };
      try {
        const forms = scope && typeof scope.get === 'function' ? scope.get('configForms') : undefined;
        const form = forms && typeof forms.get === 'function' ? forms.get('dsh-doubao-link') : undefined;
        const snap = form && typeof form.getSnapshot === 'function' ? form.getSnapshot() : undefined;
        const value = snap && snap.value && typeof snap.value === 'object' ? snap.value : {};
        return {
          showUsagePill: value.showUsagePill !== false,
          creditPerKToken: Number.isFinite(value.creditPerKToken) && value.creditPerKToken > 0
            ? value.creditPerKToken
            : 0,
        };
      } catch {
        return fallback;
      }
    }

    /** 只在豆包路由下显示（会话中途切走模型时不抢位置）。 */
    function isDoubao(selection) {
      return Boolean(selection && selection.provider === 'doubao');
    }

    const S = {
      pill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        height: 22,
        padding: '0 10px',
        borderRadius: 999,
        border: '0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
        background: 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.03))',
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        fontSize: 12,
        lineHeight: '20px',
        fontVariantNumeric: 'tabular-nums',
        cursor: 'default',
        userSelect: 'none',
        whiteSpace: 'nowrap',
      },
      strong: { color: 'var(--dsw-alias-label-primary, #111827)' },
      muted: { opacity: 0.72 },
    };

    /**
     * 输入框下方的豆包用量行。
     * props 来自 composer.dock 的标准注入：useProjection 读会话投影，useChat 读 Chat 快照。
     */
    function DoubaoUsagePill(props) {
      const scope = props.__scope;
      const selection = typeof props.useProjection === 'function' ? props.useProjection('modelSelection') : undefined;
      const pressure = typeof props.useProjection === 'function' ? props.useProjection('contextPressure') : undefined;
      const nodes = typeof props.useChat === 'function' ? props.useChat((snapshot) => (snapshot && snapshot.legacy ? snapshot.legacy.nodes : undefined)) : undefined;
      const timings = typeof props.useChat === 'function' ? props.useChat((snapshot) => (snapshot && snapshot.legacy ? snapshot.legacy.turnTimings : undefined)) : undefined;

      const cfg = readConfig(scope);
      const stat = react.useMemo(() => summarize(nodes, pressure, timings, Date.now()), [nodes, pressure, timings]);
      if (!cfg.showUsagePill) return null;

      const selectionNow = selection && selection.next ? selection.next : null;
      const selectionLast = selection && selection.lastUsed ? selection.lastUsed : null;
      if (!isDoubao(selectionNow) && !isDoubao(selectionLast)) return null;
      if (stat === null) return null;

      const model = (selectionLast && isDoubao(selectionLast) ? selectionLast.model : '')
        || (selectionNow && isDoubao(selectionNow) ? selectionNow.model : '');

      const credits = cfg.creditPerKToken > 0 && stat.totalTokens > 0
        ? (stat.totalTokens / 1000) * cfg.creditPerKToken
        : null;
      const output = `↓≈${formatTokens(stat.outputTokens)}`;
      const context = stat.contextTokens === null ? '上下文未取样' : `↑≈${formatTokens(stat.contextTokens)}`;
      const creditText = credits === null ? '积分未提供' : `≈${credits.toFixed(2)} 积分（估）`;
      const detail = [
        `豆包模型：${model || '（未记录）'}`,
        `本轮输出：≈${formatTokens(stat.outputTokens)} tokens（${stat.outputChars} 字符）`,
        `上下文估算：${stat.contextTokens === null ? '宿主未给出取样' : `≈${formatTokens(stat.contextTokens)} tokens`}`,
        `用时：${formatDuration(stat.elapsedMs)}`,
        '积分：豆包 CLI / ACP 不提供积分与余额接口，这里不编数字。',
        '',
        '用量为字符启发式估算（中文 1 字≈1 token、其他 4 字符≈1 token），不是豆包上报的真实用量。',
        '如需折算成积分，在插件配置里填 creditPerKToken（每 1K tokens 折多少积分）。',
      ].join('\n');

      return h('span', {
        style: S.pill,
        'data-doubao-usage-pill': '',
        title: detail,
        'aria-label': detail.replace(/\n/g, '；'),
      },
        h('span', { style: S.strong }, '豆包'),
        h('span', null, output),
        h('span', { style: S.muted }, '·'),
        h('span', { style: S.muted }, context),
        h('span', { style: S.muted }, '·'),
        h('span', { style: S.muted }, formatDuration(stat.elapsedMs)),
        h('span', { style: S.muted }, '·'),
        h('span', { style: S.strong }, creditText),
      );
    }

    /** 桥接工具卡：读宿主写下的 plugin 记录，渲染成聊天流里的卡片。 */
    const TOOL_CALL_EVENT = 'plugin:dsh-doubao-link/tool-call';
    const TOOL_RESULT_EVENT = 'plugin:dsh-doubao-link/tool-result';

    const TOOL_LABELS = {
      read: '读取文件',
      write: '写入文件',
      edit: '编辑文件',
      bash: '执行命令',
      grep: '搜索内容',
      glob: '查找文件',
    };

    function toolCardModel(data) {
      const name = String(data?.name ?? '工具');
      const args = typeof data?.arguments === 'string' ? data.arguments : '';
      let parsed = {};
      try { parsed = args === '' ? {} : JSON.parse(args); } catch { parsed = {}; }
      const detail = String(parsed.file_path ?? parsed.path ?? parsed.command ?? parsed.pattern ?? args).slice(0, 160);
      const status = data?.status === 'error' ? 'error' : data?.status === 'done' ? 'done' : 'running';
      const statusText = status === 'error' ? '失败' : status === 'done' ? '完成' : '执行中';
      return {
        title: TOOL_LABELS[name] ?? name,
        name,
        detail,
        status,
        statusText,
        output: typeof data?.output === 'string' ? data.output : '',
        durationMs: typeof data?.durationMs === 'number' ? data.durationMs : 0,
      };
    }

    function DoubaoBridgeToolCard({ node }) {
      const model = toolCardModel(node?.data);
      const tone = model.status === 'error' ? '#b42318' : model.status === 'done' ? '#067647' : '#8a6d3b';
      return h('div', {
        'data-doubao-tool-card': '',
        style: {
          border: '1px solid var(--dsh-border, rgba(128,128,128,.28))',
          borderRadius: '10px',
          padding: '8px 10px',
          margin: '6px 0',
          background: 'var(--dsh-surface-2, rgba(128,128,128,.06))',
          fontSize: '12px',
          lineHeight: '1.5',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('span', { style: { fontWeight: 600 } }, '豆包'),
          h('span', { style: { fontWeight: 600 } }, model.title),
          model.detail === '' ? null : h('span', {
            style: { opacity: .8, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', wordBreak: 'break-all' },
          }, model.detail),
          h('span', { style: { marginLeft: 'auto', color: tone, fontWeight: 600 } },
            model.statusText === '执行中' ? model.statusText : `${model.statusText}${model.durationMs > 0 ? ` · ${model.durationMs}ms` : ''}`),
        ),
        model.output === '' ? null : h('pre', {
          style: {
            margin: '6px 0 0',
            padding: '6px 8px',
            borderRadius: '8px',
            background: 'var(--dsh-code-bg, rgba(0,0,0,.06))',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: '180px',
            overflow: 'auto',
          },
        }, model.output),
      );
    }

    const toolCardDefinition = {
      kind: 'doubao-tool',
      target: 'chat',
      match: (event) => {
        if (event?.type !== TOOL_CALL_EVENT && event?.type !== TOOL_RESULT_EVENT) return null;
        const id = String(event.data?.id ?? '');
        if (id === '') return null;
        return { id, role: event.type === TOOL_CALL_EVENT ? 'start' : 'update' };
      },
      start: (_context, match) => {
        const data = match.event.data;
        return {
          name: String(data?.name ?? '工具'),
          arguments: String(data?.arguments ?? ''),
          turn: Number(data?.turn ?? 0),
          step: Number(data?.step ?? 0),
          status: 'running',
          output: '',
        };
      },
      update: (context, match) => {
        const data = match.event.data;
        return {
          ...context.state,
          status: data?.isError === true ? 'error' : 'done',
          output: String(data?.output ?? ''),
          durationMs: Number(data?.durationMs ?? 0),
        };
      },
      publication: 'immediate',
      buildViewNode: (context) => ({
        key: context.key,
        kind: 'doubao-tool',
        id: context.id,
        target: 'chat',
        anchorSeq: context.start?.event.seq ?? 0,
        location: context.state.turn > 0 ? { kind: 'step', turn: context.state.turn, step: context.state.step } : { kind: 'unresolved' },
        visibility: 'visible',
        data: {
          name: context.state.name,
          arguments: context.state.arguments,
          status: context.state.status,
          output: context.state.output,
          durationMs: context.state.durationMs ?? 0,
        },
      }),
    };

    const inject = ['slots', 'uiConversation'];

    function apply(ctx) {
      ctx.inject(['slots'], (scope) => {
        scope.effect(() => scope.slots.inject('conversation.composer.dock', () => scope.slots.register({
          name: 'conversation.composer.dock',
          id: 'doubao-usage',
          order: 2,
          inject: () => ({ __scope: scope }),
        }, DoubaoUsagePill)), 'dsh-doubao-link.usage-pill');
      });
      ctx.inject(['uiConversation'], (scope) => {
        scope.effect(() => scope.uiConversation.events.register(toolCardDefinition), 'dsh-doubao-link.tool-cards');
      });
    }

    exports.apply = apply;
    exports.inject = inject;
    // 纯函数给单测用；不进入任何 UI 路径。
    exports.__test = { estimateTokens, summarize, formatTokens, formatDuration, readConfig, toolCardModel, toolCardDefinition };
    return module.exports;
  },
});
