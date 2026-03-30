declare module 'imagetracerjs' {
  interface ImageData {
    width: number
    height: number
    data: Uint8ClampedArray | number[]
  }

  interface TraceOptions {
    numberofcolors?: number
    colorsampling?: number
    colorquantcycles?: number
    pathomit?: number
    ltres?: number
    qtres?: number
    scale?: number
    strokewidth?: number
    [key: string]: unknown
  }

  const ImageTracer: {
    imagedataToSVG(imagedata: ImageData, options?: TraceOptions | string): string
    imagedataToTracedata(imagedata: ImageData, options?: TraceOptions | string): unknown
    imageToSVG(url: string, callback: (svg: string) => void, options?: TraceOptions | string): void
    getsvgstring(tracedata: unknown, options?: TraceOptions | string): string
    optionpresets: Record<string, TraceOptions>
  }

  export = ImageTracer
}
