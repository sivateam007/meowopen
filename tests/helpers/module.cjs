const vm = require('node:vm');

// Harnesses written before perf-tier.js existed load modules that import its budget constants, and Node
// has no matchMedia/navigator, so it always resolves to the desktop tier — stub those values centrally
// instead of editing every imports map. An explicit entry in a harness's imports still wins.
const FALLBACK_STUBS = {
  './perf-tier.js': {
    COARSE_POINTER: false, LOW_CPU: false, SMALL_DEVICE: false,
    PED_POOL: 480, PED_BASE_COUNT: 340, CAR_COUNT: 200,
    LOW_GPU: false, RENDER_SCALE: 0.75, USE_SSR: true, USE_GTAO: true, SHADOW_TILE: 2048
  }
};

// Keep the existing isolated unit harnesses synchronous. Only the app's static import/export declarations
// are adapted; dependencies are explicit namespace stubs, and the production function bodies run unchanged.
function loadModule(source, { imports = {}, globals = {}, filename = 'module.js' } = {}) {
  const exported = [];
  const names = (list) => list.split(',').map((name) => name.trim()).filter(Boolean).map((name) => {
    const match = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(name);
    if (!match) throw new Error(`Unsupported module binding: ${name}`);
    return [match[1], match[2] || match[1]];
  });
  let code = source.replace(/^import\s+(\*[\s\S]*?|\{[\s\S]*?\})\s+from\s+(['"])([^'"\n]+)\2\s*;/gm, (_declaration, bindings, _quote, specifier) => {
    const explicit = Object.hasOwn(imports, specifier);
    if (!explicit && !Object.hasOwn(FALLBACK_STUBS, specifier)) throw new Error(`Missing import stub: ${specifier}`);
    const namespace = /^\*\s+as\s+([\w$]+)$/.exec(bindings.trim());
    const target = explicit ? `imports[${JSON.stringify(specifier)}]` : JSON.stringify(FALLBACK_STUBS[specifier]);
    if (namespace) return `const ${namespace[1]} = ${target};`;
    const fields = names(bindings.slice(1, -1)).map(([name, local]) => `${name}: ${local}`);
    return `const { ${fields.join(', ')} } = ${target};`;
  });
  code = code.replace(/^export\s*\{([^}]+)\}\s*;/gm, (_declaration, bindings) => {
    exported.push(...names(bindings));
    return '';
  });
  code = code.replace(/^export\s+(const|let|var|function|class)\s+([\w$]+)/gm, (_declaration, kind, name) => {
    exported.push([name, name]);
    return `${kind} ${name}`;
  });
  if (/^\s*(?:import|export)\b/m.test(code)) throw new Error(`Unsupported module syntax in ${filename}`);
  const properties = exported.map(([local, name]) => `${JSON.stringify(name)}: ${local}`).join(', ');
  const evaluate = vm.runInNewContext(`(function (imports) { 'use strict';\n${code}\nreturn { ${properties} };\n})`, globals, { filename });
  return evaluate(imports);
}

module.exports = { loadModule };
