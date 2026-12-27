import { ViewerError } from '../i18n.js'

export type GL = WebGL2RenderingContext
export type Program = { handle: WebGLProgram, uniforms: Record<string, WebGLUniformLocation> }

function allocated<T>(object: T | null) {
  if (!object) throw new ViewerError('map3dGpu')
  return object
}

/** A separate resource set per loaded model allows replacement or rollback without leaking GL handles. */
export class Resources {
  private release: (() => void)[] = []
  constructor(private gl: GL) {}

  dispose() {
    for (const free of this.release.reverse()) free()
    this.release = []
  }

  buffer() {
    const buffer = allocated(this.gl.createBuffer())
    this.release.push(() => this.gl.deleteBuffer(buffer))
    return buffer
  }

  texture() {
    const texture = allocated(this.gl.createTexture())
    this.release.push(() => this.gl.deleteTexture(texture))
    return texture
  }

  vao() {
    const vao = allocated(this.gl.createVertexArray())
    this.release.push(() => this.gl.deleteVertexArray(vao))
    return vao
  }

  program(vertex: string, fragment: string): Program {
    const { gl } = this
    const handle = allocated(gl.createProgram())
    this.release.push(() => gl.deleteProgram(handle))
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = allocated(gl.createShader(kind))
      try {
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new ViewerError('view3dFailed')
        gl.attachShader(handle, shader)
      } finally { gl.deleteShader(shader) }
    }
    gl.linkProgram(handle)
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw new ViewerError('view3dFailed')
    const uniforms: Record<string, WebGLUniformLocation> = {}
    const count = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS)
    for (let i = 0; i < count; i++) {
      const { name } = gl.getActiveUniform(handle, i)!
      uniforms[name] = gl.getUniformLocation(handle, name)!
    }
    return { handle, uniforms }
  }
}

export function attribute(gl: GL, id: number, size: number, stride: number, offset: number, instance = false) {
  gl.enableVertexAttribArray(id)
  gl.vertexAttribPointer(id, size, gl.FLOAT, false, stride * 4, offset * 4)
  if (instance) gl.vertexAttribDivisor(id, 1)
}
