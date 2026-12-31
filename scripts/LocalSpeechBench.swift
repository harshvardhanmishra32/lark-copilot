import Foundation
import FoundationModels
import Speech
import AVFAudio

func send(_ event:String, _ value:String="") {
    let data=try! JSONEncoder().encode([event,value])
    FileHandle.standardOutput.write(data+Data([10]))
}

@main struct LocalSpeechBench {
 static func main() async throws {
    guard SystemLanguageModel.default.isAvailable,
          let locale = await SpeechTranscriber.installedLocales.first(where:{$0.identifier=="en_US"}) else {send("unavailable");return}
    #if DICTATION
    let speech=DictationTranscriber(locale:locale,preset:.progressiveShortDictation)
    #else
    let speech=SpeechTranscriber(locale:locale,preset:.progressiveTranscription)
    #endif
    let analyzer=SpeechAnalyzer(modules:[speech])
    guard let format=await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith:[speech]) else {send("noFormat");return}
    send("format",format.description)
    guard format.sampleRate==16000 && format.commonFormat == .pcmFormatInt16 && format.channelCount==1 else{return}
    let (stream,writer)=AsyncStream.makeStream(of:AnalyzerInput.self)
    let context=AnalysisContext()
    context.contextualStrings[.general]=TechnicalContext.vocabulary
    try await analyzer.setContext(context)
    try await analyzer.prepareToAnalyze(in:format)
    try await analyzer.start(inputSequence:stream)
    let task=Task {
      for try await item in speech.results {
        let raw=String(item.text.characters)
        if item.isFinal {
          send("raw",raw)
          send("final",TechnicalContext.corrected(raw))
        } else { send("partial",raw) }
      }
    }
    let session=LanguageModelSession(instructions:"Give one accurate technical interview sentence, about 20 words. Answer the requested operation directly with its cause. Use relevant reference facts. Avoid unrelated claims.")
    session.prewarm()
    send("ready")
    var silent=0, spoken=0
    for try await line in FileHandle.standardInput.bytes.lines {
      if line=="end" {break}
      if line.hasPrefix("question:") {
        let q=String(line.dropFirst(9))
        for try await part in session.streamResponse(to:TechnicalContext.prompt(q),options:GenerationOptions(samplingMode:.greedy)) {
           send("answer",part.content)
        }
        send("done")
        break
      }
      guard let data=Data(base64Encoded:line),!data.isEmpty,data.count<=16000 else {continue}
      let frames=AVAudioFrameCount(data.count/2)
      let buf=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:frames)!
      buf.frameLength=frames
      data.copyBytes(to:UnsafeMutableRawBufferPointer(start:buf.int16ChannelData![0],count:Int(frames)*2))
      writer.yield(AnalyzerInput(buffer:buf))
      let samples=UnsafeBufferPointer(start:buf.int16ChannelData![0],count:Int(frames))
      if samples.contains(where:{$0.magnitude>300}) {
        silent=0
        spoken+=Int(frames)
      } else {
        silent+=Int(frames)
        if spoken>16000 && silent>=7200 {
          spoken=0
          writer.finish(); try await analyzer.finalizeAndFinishThroughEndOfInput()
        }
      }
    }
    writer.finish()
    await analyzer.cancelAndFinishNow()
    task.cancel()
 }
}
