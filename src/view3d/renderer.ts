import { ViewerError } from '../i18n.js'
import type { Point } from '../model.js'
import type { Mesh } from '../tactical3d/index.js'
import { Architecture } from './architecture.js'
import type { SurfaceDraw } from './architecture.js'
import type { View } from './camera.js'
import { dot } from './coords3d.js'
import type { GlbScene } from './glb.js'
import { attribute, Resources } from './gpu.js'
import type { GL, Program } from './gpu.js'
import type { Surface } from './ground.js'
import type { Instance, Shape, TacticalScene } from './scene.js'
import * as shaders from './shaders.js'
import { unitShapes } from './surfaces.js'

type Draw = { depth: number, object: Instance | SurfaceDraw }
const style: Record<Shape, number> = { triangle: 0, disc: 0, capsule: 1, wall: 2, sphere: 3 }
const instanceFloats = 20

export class Renderer {
  private gl: GL
  private resources: Resources
  private ground: Program
  private map: Program
  private shadow: Program
  private entity: Program
  private tactical: Program
  private line: Program
  private groundVao: WebGLVertexArrayObject
  private entityVao: WebGLVertexArrayObject
  private meshVao: WebGLVertexArrayObject
  private meshBuffers: WebGLBuffer[]
  private meshIndex: WebGLBuffer
  private lineVao: WebGLVertexArrayObject
  private groundBuffer: WebGLBuffer
  private instances: WebGLBuffer
  private lines: WebGLBuffer
  private texture: WebGLTexture
  private ranges: ReturnType<typeof unitShapes>['ranges']
  private architecture?: Architecture
  private surface?: Surface
  private data = new Float32Array(128 * instanceFloats)
  private matrix = new Float32Array(16)

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true, stencil: false })
    if (!gl || gl.isContextLost()) throw new ViewerError('view3dUnsupported')
    this.gl = gl
    const resources = this.resources = new Resources(gl)
    try {
      this.ground = resources.program(shaders.groundVertex, shaders.groundFragment)
      this.map = resources.program(shaders.mapVertex, shaders.mapFragment)
      this.shadow = resources.program(shaders.mapVertex, shaders.shadowFragment)
      this.entity = resources.program(shaders.entityVertex, shaders.entityFragment)
      this.tactical = resources.program(shaders.mapVertex, shaders.tacticalFragment)
      this.line = resources.program(shaders.lineVertex, shaders.lineFragment)

      this.texture = resources.texture()
      this.groundVao = resources.vao()
      gl.bindVertexArray(this.groundVao)
      this.groundBuffer = resources.buffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, this.groundBuffer)
      attribute(gl, 0, 3, 5, 0)
      attribute(gl, 1, 2, 5, 3)

      const { vertices, ranges } = unitShapes()
      this.ranges = ranges
      this.entityVao = resources.vao()
      gl.bindVertexArray(this.entityVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, resources.buffer())
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
      attribute(gl, 0, 3, 6, 0)
      attribute(gl, 1, 3, 6, 3)
      this.instances = resources.buffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances)
      for (let i = 0; i < 5; i++) attribute(gl, i + 2, 4, instanceFloats, i * 4, true)

      this.meshVao = resources.vao()
      gl.bindVertexArray(this.meshVao)
      this.meshBuffers = [3, 3, 4].map((size, location) => {
        const buffer = resources.buffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
        attribute(gl, location, size, size, 0)
        return buffer
      })
      this.meshIndex = resources.buffer()
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.meshIndex)

      this.lineVao = resources.vao()
      gl.bindVertexArray(this.lineVao)
      this.lines = resources.buffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lines)
      attribute(gl, 0, 3, 11, 0, true)
      attribute(gl, 1, 3, 11, 3, true)
      attribute(gl, 2, 4, 11, 6, true)
      attribute(gl, 3, 1, 11, 10, true)
      gl.bindVertexArray(null)
      gl.enable(gl.DEPTH_TEST)
      gl.depthFunc(gl.LEQUAL)
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
      gl.clearColor(0.043, 0.067, 0.094, 1)
    } catch (error) {
      resources.dispose()
      throw error
    }
  }

  setMap(scene?: GlbScene, levels: Point = [-1e20, 1e20]) {
    if (this.architecture && this.architecture.scene === scene) {
      this.architecture.setLevels(this.shadow, levels)
      return
    }
    const next = scene && new Architecture(this.gl, scene, this.shadow, levels)
    this.architecture?.dispose()
    this.architecture = next
  }

  private floor(surface: Surface) {
    const { gl, ground: { handle, uniforms: u } } = this
    gl.useProgram(handle)
    gl.bindVertexArray(this.groundVao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    if (this.surface !== surface) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.groundBuffer)
      gl.bufferData(gl.ARRAY_BUFFER, surface.vertices, gl.STATIC_DRAW)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, surface.image)
      gl.generateMipmap(gl.TEXTURE_2D)
      this.surface = surface
    }
    gl.uniformMatrix4fv(u.view, false, this.matrix)
    gl.uniform1i(u.art, 0)
    gl.uniform1f(u.opacity, surface.opacity)
    gl.drawArrays(gl.TRIANGLES, 0, 6)
  }

  private beams(view: View, scene: TacticalScene) {
    if (!scene.lineCount) return
    const { gl, line: { handle, uniforms: u } } = this
    gl.disable(gl.CULL_FACE)
    gl.useProgram(handle)
    gl.uniformMatrix4fv(u.view, false, this.matrix)
    gl.uniform2f(u.size, view.width, view.height)
    gl.bindVertexArray(this.lineVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lines)
    gl.bufferData(gl.ARRAY_BUFFER, scene.lines, gl.STREAM_DRAW, 0, scene.lineCount * 11)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, scene.lineCount)
  }

  /** Both passes stream into one persistent VAO. Each batch is drawn before
   * its buffers are reused, with depth and blending selected by draw(). */
  private mesh(view: View, batch?: Mesh) {
    if (!batch?.indices.length) return
    const { gl, tactical: { handle, uniforms: u } } = this
    gl.disable(gl.CULL_FACE)
    gl.useProgram(handle)
    gl.uniformMatrix4fv(u.view, false, this.matrix)
    gl.uniform3fv(u.eye, view.eye)
    gl.bindVertexArray(this.meshVao)
    const data = [batch.positions, batch.normals, batch.colors]
    for (let i = 0; i < data.length; i++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.meshBuffers[i])
      gl.bufferData(gl.ARRAY_BUFFER, data[i], gl.STREAM_DRAW)
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.meshIndex)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, batch.indices, gl.STREAM_DRAW)
    gl.drawElements(gl.TRIANGLES, batch.indices.length, gl.UNSIGNED_INT, 0)
  }

  private entities(view: View, items: Draw[], cut: boolean) {
    if (!items.length) return
    const { gl, entity: { handle, uniforms: u } } = this
    const size = items.length * instanceFloats
    if (size > this.data.length) this.data = new Float32Array(size * 2)
    for (let i = 0; i < items.length; i++) {
      const { object } = items[i]
      if (!('shape' in object)) continue
      this.data.set(object.matrix, i * instanceFloats)
      this.data.set(object.tint, i * instanceFloats + 16)
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances)
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.STREAM_DRAW, 0, size)
    let active = false
    for (let i = 0; i < items.length;) {
      const { object } = items[i]
      if (!('shape' in object)) {
        this.architecture!.use(this.map, view, this.matrix, cut)
        this.architecture!.draw(this.map, object)
        active = false
        i++
        continue
      }
      if (!active) {
        gl.useProgram(handle)
        gl.disable(gl.CULL_FACE)
        gl.uniformMatrix4fv(u.view, false, this.matrix)
        gl.uniform3fv(u.eye, view.eye)
        gl.bindVertexArray(this.entityVao)
        active = true
      }
      const { shape } = object
      let end = i + 1
      while (end < items.length) {
        const next = items[end].object
        if (!('shape' in next) || next.shape !== shape) break
        end++
      }
      for (let k = 0; k < 5; k++) {
        gl.vertexAttribPointer(k + 2, 4, gl.FLOAT, false, instanceFloats * 4, (i * instanceFloats + k * 4) * 4)
      }
      gl.uniform1i(u.style, style[shape])
      const { first, count } = this.ranges[shape]
      gl.drawArraysInstanced(gl.TRIANGLES, first, count, end - i)
      i = end
    }
  }

  draw(view: View, scene: TacticalScene, floor?: Surface, cut = false) {
    const { gl, architecture } = this
    if (gl.isContextLost()) return
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.enable(gl.DEPTH_TEST)
    gl.depthMask(true)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    this.matrix.set(view.matrix)
    const opaque: Draw[] = [], transparent: Draw[] = []
    if (architecture) {
      architecture.use(this.map, view, this.matrix, cut)
      // Collision floors and wall bases can be coplanar but triangulated differently.
      // Break depth ties in material order, bounded even on maps with thousands of batches.
      const surfaces = architecture.opaque
      gl.enable(gl.POLYGON_OFFSET_FILL)
      for (let i = 0; i < surfaces.length; i++) {
        const layer = i * 3 / Math.max(3, surfaces.length - 1)
        gl.polygonOffset(layer * 0.025, layer * 1.5)
        architecture.draw(this.map, surfaces[i])
      }
      gl.disable(gl.POLYGON_OFFSET_FILL)
      for (const object of architecture.transparent) transparent.push({ object, depth: dot(object.at, view.forward) })
    } else if (floor) this.floor(floor)

    for (const object of scene.objects) {
      const m = object.matrix
      if (object.tint[3] >= 1) opaque.push({ object, depth: style[object.shape] })
      else transparent.push({ object, depth: dot([m[12], m[13], m[14]], view.forward) })
    }
    this.entities(view, opaque.sort((a, b) => a.depth - b.depth), cut)
    this.mesh(view, scene.tactical?.opaque)
    gl.depthMask(false)
    gl.enable(gl.BLEND)
    this.entities(view, transparent.sort((a, b) => b.depth - a.depth), cut)
    this.mesh(view, scene.tactical?.translucent)
    this.beams(view, scene)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)
    gl.depthMask(true)
    gl.bindVertexArray(null)
  }

  dispose() {
    const { gl } = this
    gl.useProgram(null)
    gl.bindVertexArray(null)
    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
    this.architecture?.dispose()
    this.resources.dispose()
  }
}
