import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function parseColor(raw) {
  const value = raw.trim();
  if (value.startsWith('#')) {
    const hex = value.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    if (hex.length === 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
  }
  const rgbaMatch = value.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i
  );
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
    };
  }
  const modernRgbMatch = value.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?)(%)?)?\s*\)$/i
  );
  if (modernRgbMatch) {
    let a = 1;
    if (modernRgbMatch[4] !== undefined) {
      a = Number(modernRgbMatch[4]);
      if (modernRgbMatch[5] === '%') a /= 100;
    }
    return {
      r: Number(modernRgbMatch[1]),
      g: Number(modernRgbMatch[2]),
      b: Number(modernRgbMatch[3]),
      a,
    };
  }
  throw new Error(`Unsupported color format: "${raw}"`);
}

function compositeOver(fg, bg) {
  const a = fg.a ?? 1;
  if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function relativeLuminance({ r, g, b }) {
  const toLinear = (channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractTokensFromBlock(block) {
  const tokens = {};
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(block)) !== null) {
    tokens[m[1]] = m[2].trim();
  }
  return tokens;
}

function parseStylesheetThemes(cssText) {
  const lightMatch = cssText.match(/^:root\s*\{([\s\S]*?)\n\}/m);
  if (!lightMatch) {
    throw new Error('Could not find light :root token block');
  }
  const darkMatch = cssText.match(/^html\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/m);
  if (!darkMatch) {
    throw new Error('Could not find dark html[data-theme="dark"] token block');
  }

  const light = extractTokensFromBlock(lightMatch[1]);
  const dark = { ...light, ...extractTokensFromBlock(darkMatch[1]) };
  return { light, dark };
}

function resolveColor(tokens, spec) {
  if (typeof spec === 'string') {
    const raw = spec.startsWith('--') ? tokens[spec] : spec;
    if (!raw) throw new Error(`Missing token ${spec}`);
    return parseColor(raw);
  }
  if (spec && typeof spec === 'object' && 'over' in spec) {
    const fg = resolveColor(tokens, spec.color);
    const bg = resolveColor(tokens, spec.over);
    return compositeOver(fg, bg);
  }
  throw new Error(`Invalid color spec: ${JSON.stringify(spec)}`);
}

function checkUndefinedCustomProperties(fileLabel, cssText, definedTokens) {
  const failures = [];
  const varRe = /var\(\s*(--[a-z0-9-]+)\s*\)/gi;
  let m;
  while ((m = varRe.exec(cssText)) !== null) {
    const token = m[1];
    if (!(token in definedTokens)) {
      failures.push(`${fileLabel}: undefined CSS custom property var(${token})`);
    }
  }
  return failures;
}

const CARD_OVER_VIEW = { color: '--card-bg', over: '--view-bg' };
const CARD_HOVER = { color: '--surface-hover', over: CARD_OVER_VIEW };

const CHECK_SPECS = [
  {
    file: 'src/popup/style.css',
    pairs: [
      { label: 'text on window-bg', fg: '--text', bg: '--window-bg', min: 4.5 },
      { label: 'text on card-bg', fg: '--text', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'text-secondary on window-bg', fg: '--text-secondary', bg: '--window-bg', min: 4.5 },
      { label: 'text-secondary on card-bg', fg: '--text-secondary', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'text-secondary on surface-subtle', fg: '--text-secondary', bg: '--surface-subtle', min: 4.5 },
      { label: 'text-muted on window-bg', fg: '--text-muted', bg: '--window-bg', min: 4.5 },
      { label: 'text-muted on card-bg', fg: '--text-muted', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'text-muted on surface-subtle', fg: '--text-muted', bg: '--surface-subtle', min: 4.5 },
      { label: 'accent-on-fill on accent-fill', fg: '--accent-on-fill', bg: '--accent-fill', min: 4.5 },
      { label: 'accent-on-fill on accent-hover', fg: '--accent-on-fill', bg: '--accent-hover', min: 4.5 },
      { label: 'accent-fg on card-bg', fg: '--accent-fg', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'accent-fg on accent-soft over card-bg', fg: '--accent-fg', bg: { color: '--accent-soft', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'badge-vp-fg on badge-vp-bg over card-bg', fg: '--badge-vp-fg', bg: { color: '--badge-vp-bg', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'badge-win-fg on badge-win-bg over card-bg', fg: '--badge-win-fg', bg: { color: '--badge-win-bg', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'badge-vp-fg on badge-vp-bg over active row (accent-soft over card-bg)', fg: '--badge-vp-fg', bg: { color: '--badge-vp-bg', over: { color: '--accent-soft', over: CARD_OVER_VIEW } }, min: 4.5 },
      { label: 'badge-win-fg on badge-win-bg over active row (accent-soft over card-bg)', fg: '--badge-win-fg', bg: { color: '--badge-win-bg', over: { color: '--accent-soft', over: CARD_OVER_VIEW } }, min: 4.5 },
      { label: 'warn-fg on warn-bg over window-bg', fg: '--warn-fg', bg: { color: '--warn-bg', over: '--window-bg' }, min: 4.5 },
      { label: 'warn-fg on warn-bg over card-bg', fg: '--warn-fg', bg: { color: '--warn-bg', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'warn-fg on warn-bg over card-hover', fg: '--warn-fg', bg: { color: '--warn-bg', over: CARD_HOVER }, min: 4.5 },
      { label: 'warn-fg on warn-bg over active row (accent-soft over card-bg)', fg: '--warn-fg', bg: { color: '--warn-bg', over: { color: '--accent-soft', over: CARD_OVER_VIEW } }, min: 4.5 },
      { label: 'info-fg on info-bg over window-bg', fg: '--info-fg', bg: { color: '--info-bg', over: '--window-bg' }, min: 4.5 },
      { label: 'error-fg on error-bg over window-bg', fg: '--error-fg', bg: { color: '--error-bg', over: '--window-bg' }, min: 4.5 },
      { label: 'error-fg on error-bg over card-bg', fg: '--error-fg', bg: { color: '--error-bg', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'toast-fg on toast-bg over window-bg', fg: '--toast-fg', bg: { color: '--toast-bg', over: '--window-bg' }, min: 4.5 },
      { label: 'border-strong on card-bg (UI boundary)', fg: '--border-strong', bg: CARD_OVER_VIEW, min: 3.0 },
      { label: 'border-strong on surface-subtle (UI boundary)', fg: '--border-strong', bg: '--surface-subtle', min: 3.0 },
      { label: 'accent-blue focus ring on card-bg', fg: '--accent-blue', bg: CARD_OVER_VIEW, min: 3.0 },
      { label: 'accent-blue focus ring on window-bg', fg: '--accent-blue', bg: '--window-bg', min: 3.0 },
    ],
  },
  {
    file: 'src/options/style.css',
    pairs: [
      { label: 'text on window-bg', fg: '--text', bg: '--window-bg', min: 4.5 },
      { label: 'text on card-bg', fg: '--text', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'text on sidebar-bg', fg: '--text', bg: '--sidebar-bg', min: 4.5 },
      { label: 'text on sidebar selected row', fg: '--text', bg: { color: '--selected-tint', over: '--sidebar-bg' }, min: 4.5 },
      { label: 'text on dialog-bg', fg: '--text', bg: '--dialog-bg', min: 4.5 },
      { label: 'text-secondary on window-bg', fg: '--text-secondary', bg: '--window-bg', min: 4.5 },
      { label: 'text-secondary on card-bg', fg: '--text-secondary', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'text-secondary on surface-subtle', fg: '--text-secondary', bg: '--surface-subtle', min: 4.5 },
      { label: 'text-muted on window-bg', fg: '--text-muted', bg: '--window-bg', min: 4.5 },
      { label: 'text-muted on card-bg', fg: '--text-muted', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'text-muted on sidebar-bg', fg: '--text-muted', bg: '--sidebar-bg', min: 4.5 },
      { label: 'text-muted on surface-subtle', fg: '--text-muted', bg: '--surface-subtle', min: 4.5 },
      { label: 'accent-on-fill on accent-fill', fg: '--accent-on-fill', bg: '--accent-fill', min: 4.5 },
      { label: 'accent-on-fill on accent-hover', fg: '--accent-on-fill', bg: '--accent-hover', min: 4.5 },
      { label: 'accent-fg on card-bg', fg: '--accent-fg', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'accent-fg on surface-subtle', fg: '--accent-fg', bg: '--surface-subtle', min: 4.5 },
      { label: 'accent-fg on accent-soft over window-bg', fg: '--accent-fg', bg: { color: '--accent-soft', over: '--window-bg' }, min: 4.5 },
      { label: 'accent-fg on accent-soft over card-bg', fg: '--accent-fg', bg: { color: '--accent-soft', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'badge-vp-fg on badge-vp-bg over card-bg', fg: '--badge-vp-fg', bg: { color: '--badge-vp-bg', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'badge-win-fg on badge-win-bg over card-bg', fg: '--badge-win-fg', bg: { color: '--badge-win-bg', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'danger on danger-soft over card-bg', fg: '--danger', bg: { color: '--danger-soft', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'warn-fg on warn-bg over window-bg', fg: '--warn-fg', bg: { color: '--warn-bg', over: '--window-bg' }, min: 4.5 },
      { label: 'warn-fg on warn-bg over card-bg', fg: '--warn-fg', bg: { color: '--warn-bg', over: CARD_OVER_VIEW }, min: 4.5 },
      { label: 'warn-fg on card-bg', fg: '--warn-fg', bg: CARD_OVER_VIEW, min: 4.5 },
      { label: 'toast-fg on toast-bg over window-bg', fg: '--toast-fg', bg: { color: '--toast-bg', over: '--window-bg' }, min: 4.5 },
      { label: 'border-strong on card-bg (UI boundary & toggle track)', fg: '--border-strong', bg: CARD_OVER_VIEW, min: 3.0 },
      { label: 'border-strong on surface-subtle (UI boundary)', fg: '--border-strong', bg: '--surface-subtle', min: 3.0 },
      { label: 'accent-blue switch & focus ring on card-bg', fg: '--accent-blue', bg: CARD_OVER_VIEW, min: 3.0 },
      { label: 'accent-blue focus ring on window-bg', fg: '--accent-blue', bg: '--window-bg', min: 3.0 },
    ],
  },
];

function extractTooltipCss(contentTsText) {
  const match = contentTsText.match(/style\.textContent\s*=\s*`([\s\S]*?)`;/);
  if (!match) {
    throw new Error('Could not find tooltip style.textContent block in src/content/index.ts');
  }
  return match[1];
}

function stripCssCommentsAndNestedAtRules(cssText) {
  const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '';
  let i = 0;
  while (i < withoutComments.length) {
    if (withoutComments[i] === '@') {
      const rest = withoutComments.slice(i);
      const atRuleMatch = rest.match(/^@(?:media|supports|keyframes|-webkit-keyframes|container|layer)\b/i);
      if (atRuleMatch) {
        const braceStart = withoutComments.indexOf('{', i);
        const semiEnd = withoutComments.indexOf(';', i);
        if (semiEnd !== -1 && (braceStart === -1 || semiEnd < braceStart)) {
          i = semiEnd + 1;
          continue;
        }
        if (braceStart !== -1) {
          let depth = 0;
          let j = braceStart;
          while (j < withoutComments.length) {
            if (withoutComments[j] === '{') depth += 1;
            else if (withoutComments[j] === '}') {
              depth -= 1;
              if (depth === 0) {
                j += 1;
                break;
              }
            }
            j += 1;
          }
          i = j;
          continue;
        }
      }
    }
    out += withoutComments[i];
    i += 1;
  }
  return out;
}

function extractCssRuleDeclarations(cssText, selector) {
  const topLevelCss = stripCssCommentsAndNestedAtRules(cssText);
  const decls = {};
  let found = false;
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let ruleMatch;
  while ((ruleMatch = ruleRe.exec(topLevelCss)) !== null) {
    const selectors = ruleMatch[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!selectors.includes(selector)) continue;
    found = true;
    const declRe = /([a-z-]+)\s*:\s*([^;]+);/gi;
    let m;
    while ((m = declRe.exec(ruleMatch[2])) !== null) {
      decls[m[1].trim().toLowerCase()] = m[2].trim();
    }
  }
  if (!found) {
    throw new Error(`Could not find CSS rule "${selector}" in tooltip stylesheet`);
  }
  return decls;
}

function resolveCssValue(raw, hostTokens, depth = 0) {
  if (depth > 8) {
    throw new Error(`Cyclic CSS var() reference while resolving "${raw}"`);
  }
  const trimmed = raw.trim();
  const varMatch = trimmed.match(/^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([\s\S]+?))?\s*\)$/i);
  if (varMatch) {
    const tokenName = varMatch[1];
    const fallback = varMatch[2]?.trim();
    const tokenVal = hostTokens[tokenName];
    if (tokenVal) {
      return resolveCssValue(tokenVal, hostTokens, depth + 1);
    }
    if (fallback) {
      return resolveCssValue(fallback, hostTokens, depth + 1);
    }
    throw new Error(`Missing tooltip host token ${tokenName}`);
  }
  return trimmed;
}

function checkContentTooltipContrast() {
  const file = 'src/content/index.ts';
  const fullPath = path.join(ROOT, file);
  const tsText = fs.readFileSync(fullPath, 'utf8');
  const cssText = extractTooltipCss(tsText);

  const hostMatch = cssText.match(/:host\s*\{([\s\S]*?)\}/m);
  const hostTokens = hostMatch ? extractTokensFromBlock(hostMatch[1]) : {};
  const tooltipFailures = [...checkUndefinedCustomProperties(file, cssText, hostTokens)];

  const tipRule = extractCssRuleDeclarations(cssText, '.fs-tip');
  const labelRule = extractCssRuleDeclarations(cssText, '.fs-label');
  const valRule = extractCssRuleDeclarations(cssText, '.fs-val');
  const primaryValRule = extractCssRuleDeclarations(cssText, '.fs-val.primary');
  const bpRule = extractCssRuleDeclarations(cssText, '.fs-bp');
  const overflowRule = extractCssRuleDeclarations(cssText, '.fs-overflow');

  const tipBg = resolveCssValue(tipRule.background, hostTokens);
  const tooltipPairs = [
    { label: '.fs-tip text on .fs-tip bg', fg: resolveCssValue(tipRule.color, hostTokens), bg: tipBg, min: 4.5 },
    { label: '.fs-label on .fs-tip bg', fg: resolveCssValue(labelRule.color, hostTokens), bg: tipBg, min: 4.5 },
    { label: '.fs-val on .fs-tip bg', fg: resolveCssValue(valRule.color, hostTokens), bg: tipBg, min: 4.5 },
    {
      label: '.fs-val.primary on .fs-tip bg',
      fg: resolveCssValue(primaryValRule.color, hostTokens),
      bg: tipBg,
      min: 4.5,
    },
    {
      label: '.fs-bp on .fs-bp bg over .fs-tip bg',
      fg: resolveCssValue(bpRule.color, hostTokens),
      bg: { color: resolveCssValue(bpRule.background, hostTokens), over: tipBg },
      min: 4.5,
    },
    {
      label: '.fs-overflow on .fs-overflow bg over .fs-tip bg',
      fg: resolveCssValue(overflowRule.color, hostTokens),
      bg: { color: resolveCssValue(overflowRule.background, hostTokens), over: tipBg },
      min: 4.5,
    },
  ];

  const hostPages = ['#ffffff', '#000000'];
  let checks = 0;

  for (const pageBg of hostPages) {
    const pageColor = parseColor(pageBg);
    for (const pair of tooltipPairs) {
      checks += 1;
      const fg = parseColor(pair.fg);
      let effectiveBg;
      if (typeof pair.bg === 'string') {
        effectiveBg = compositeOver(parseColor(pair.bg), pageColor);
      } else {
        const baseOverPage = compositeOver(parseColor(pair.bg.over), pageColor);
        effectiveBg = compositeOver(parseColor(pair.bg.color), baseOverPage);
      }
      const ratio = contrastRatio(fg, effectiveBg);
      if (ratio < pair.min) {
        tooltipFailures.push(
          `${file} [over ${pageBg}] ${pair.label}: ${ratio.toFixed(2)}:1 < ${pair.min.toFixed(1)}:1`
        );
      }
    }
  }

  return { checks, failures: tooltipFailures };
}

let totalChecks = 0;
const failures = [];

for (const spec of CHECK_SPECS) {
  const fullPath = path.join(ROOT, spec.file);
  const cssText = fs.readFileSync(fullPath, 'utf8');
  const themes = parseStylesheetThemes(cssText);

  failures.push(...checkUndefinedCustomProperties(spec.file, cssText, themes.light));
  failures.push(...checkUndefinedCustomProperties(spec.file, cssText, themes.dark));

  for (const [themeName, tokens] of Object.entries(themes)) {
    for (const pair of spec.pairs) {
      totalChecks += 1;
      const fg = resolveColor(tokens, pair.fg);
      const bg = resolveColor(tokens, pair.bg);
      const ratio = contrastRatio(fg, bg);
      if (ratio < pair.min) {
        failures.push(
          `${spec.file} [${themeName}] ${pair.label}: ${ratio.toFixed(2)}:1 < ${pair.min.toFixed(1)}:1`
        );
      }
    }
  }
}

const tooltipResult = checkContentTooltipContrast();
totalChecks += tooltipResult.checks;
failures.push(...tooltipResult.failures);

if (failures.length > 0) {
  console.error(`Contrast check failed (${failures.length} issue(s) across ${totalChecks} checks):`);
  for (const f of failures) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}

console.log(`Contrast check passed: ${totalChecks} WCAG 2.2 AA token pair checks succeeded.`);
