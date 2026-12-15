/* Forward-compatible raw WebGL2 shader layer for future Prism/wallpaper themes.
 * Phase 1 only exposes the lifecycle surface; no Prism code or assets are used. */
function raxCreateShaderLayer(opts) {
  var canvas = null, gl = null, program = null, disposed = false, paused = false;
  var vert = "attribute vec2 a;void main(){gl_Position=vec4(a,0.0,1.0);}";
  var frag = "precision mediump float;uniform vec2 u_res;uniform float u_time;uniform vec3 u_color;" +
    "void main(){vec2 p=gl_FragCoord.xy/u_res;float w=0.5+0.5*sin(p.x*6.283+p.y*3.0+u_time*0.5);gl_FragColor=vec4(u_color*w,0.0);}";
  function compile(type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); throw new Error("shader_compile_failed"); }
    return sh;
  }
  return {
    mount: function (container) {
      if (disposed || canvas) return false;
      canvas = opts.document.createElement("canvas");
      canvas.width = opts.width || 1; canvas.height = opts.height || 1;
      canvas.style.cssText = "position:absolute;inset:0;pointer-events:none";
      gl = canvas.getContext("webgl2", { alpha: true, antialias: false, premultipliedAlpha: true });
      if (!gl) { canvas = null; return false; }
      try {
        program = gl.createProgram();
        gl.attachShader(program, compile(gl.VERTEX_SHADER, vert));
        gl.attachShader(program, compile(gl.FRAGMENT_SHADER, frag));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("shader_link_failed");
      } catch (e) { if (program) gl.deleteProgram(program); program = null; gl.getExtension("WEBGL_lose_context") && gl.getExtension("WEBGL_lose_context").loseContext(); gl = null; canvas = null; return false; }
      container.appendChild(canvas);
      return true;
    },
    resize: function (w, h, dpr) { if (!canvas || !gl) return; canvas.width = Math.max(1, Math.floor(w * (dpr || 1))); canvas.height = Math.max(1, Math.floor(h * (dpr || 1))); if (gl) gl.viewport(0, 0, canvas.width, canvas.height); },
    update: function () { if (!gl || !program || paused || disposed) return; gl.useProgram(program); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); },
    setQuality: function () { },
    pause: function () { paused = true; },
    resume: function () { paused = false; },
    dispose: function () { disposed = true; if (gl && program) gl.deleteProgram(program); program = null; gl = null; if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas); canvas = null; }
  };
}
