package expo.modules.offlinespeech

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.HandlerThread
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale

private const val NO_VOICE = "Install an offline English voice in Android’s text-to-speech settings."
private const val FAILED = "Could not play this word. Check your offline English voice."
private const val CANCELLED = "ERR_SPEECH_CANCELLED"

private fun installedEnglish(voice: Voice): Boolean =
  voice.locale.language == "en" && !voice.isNetworkConnectionRequired &&
    TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in voice.features

class OfflineSpeechModule : Module() {
  // Initializing a vendor engine and listing voices can block on an IPC call.
  // Keep the app's main thread free and serialize engine callbacks with stops.
  private val worker = lazy {
    Handler(HandlerThread("OfflineSpeech").apply { start() }.looper)
  }
  private var pending: Promise? = null
  private var recordings: RecordingIndex? = null
  private var player: MediaPlayer? = null
  private var engine: TextToSpeech? = null
  private var timeout: Runnable? = null
  private var sequence = 0L

  override fun definition() = ModuleDefinition {
    Name("OfflineSpeech")

    AsyncFunction("listen") { word: String, partOfSpeech: String, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null || word.isBlank() || word.length > TextToSpeech.getMaxSpeechInputLength()) {
        promise.reject("ERR_SPEECH", FAILED, null)
      } else {
        worker.value.post { begin(context, word, partOfSpeech, promise) }
      }
    }

    AsyncFunction("stop") { stop() }
    OnActivityEntersBackground { stop() }
    OnDestroy { stop(destroy = true) }
  }

  private fun stop(destroy: Boolean = false) {
    if (!worker.isInitialized()) return
    worker.value.post {
      finish(sequence, CANCELLED)
      if (destroy) worker.value.looper.quitSafely()
    }
  }

  private fun begin(context: Context, word: String, partOfSpeech: String, promise: Promise) {
    finish(sequence, CANCELLED)
    val request = ++sequence
    pending = promise
    try {
      val index = recordings ?: RecordingIndex(context.assets.list("words") ?: emptyArray())
        .also { recordings = it }
      val name = index.find(word, partOfSpeech)
      if (name != null) {
        playRecording(request, context, word, name)
        return
      }
    } catch (_: Exception) {
      // A damaged asset or decoder must not disable the system voice.
    }
    startSpeech(request, context, word)
  }

  private fun setTimeout(ms: Long, action: Runnable) {
    timeout?.let { worker.value.removeCallbacks(it) }
    timeout = action
    worker.value.postDelayed(action, ms)
  }

  private fun playRecording(request: Long, context: Context, word: String, name: String) {
    // Construct on our HandlerThread so MediaPlayer callbacks share the same
    // looper as stop(), timeouts and TTS. Ignore late events after fallback.
    val audio = MediaPlayer()
    player = audio
    fun fallback() {
      if (player === audio) startSpeech(request, context, word)
    }
    audio.setOnPreparedListener {
      if (player === audio) {
        try {
          audio.start()
        } catch (_: Exception) {
          fallback()
        }
      }
    }
    audio.setOnCompletionListener { if (player === audio) finish(request) }
    audio.setOnErrorListener { _, _, _ ->
      fallback()
      true
    }
    audio.setAudioAttributes(AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
      .build())
    context.assets.openFd("words/$name").use { audio.setDataSource(it) }
    setTimeout(8000L) { fallback() }
    audio.prepareAsync()
  }

  private fun releasePlayer() {
    val audio = player ?: return
    player = null
    runCatching { audio.release() }
  }

  private fun startSpeech(request: Long, context: Context, word: String) {
    if (request != sequence || pending == null) return
    releasePlayer()
    setTimeout(15000L) { finish(request, FAILED) }
    try {
      // An engine can fail synchronously inside the constructor. Always queue
      // the callback so engine assignment finishes before playback begins.
      engine = TextToSpeech(context) { status ->
        worker.value.post {
          if (status == TextToSpeech.SUCCESS) play(request, word)
          else finish(request, NO_VOICE)
        }
      }
    } catch (_: Exception) {
      finish(request, NO_VOICE)
    }
  }

  private fun play(request: Long, word: String) {
    if (request != sequence || pending == null) return
    val tts = engine ?: return finish(request, NO_VOICE)
    try {
      val voices = tts.voices.orEmpty().filter(::installedEnglish).sortedWith(
        compareByDescending<Voice> { it.locale.country == Locale.getDefault().country }
          .thenByDescending { it.locale == Locale.US }
          .thenByDescending { it.quality }
      )
      // Never fall back to setLanguage() or to the engine's default voice.
      val selected = voices.any { candidate ->
        tts.setVoice(candidate) == TextToSpeech.SUCCESS &&
          tts.voice?.let { it.name == candidate.name && installedEnglish(it) } == true
      }
      if (!selected) return finish(request, NO_VOICE)

      tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(id: String?) = Unit
        override fun onDone(id: String?) { worker.value.post { finish(request) } }
        @Deprecated("Required by UtteranceProgressListener")
        override fun onError(id: String?) { worker.value.post { finish(request, FAILED) } }
        override fun onStop(id: String?, interrupted: Boolean) {
          worker.value.post { finish(request, CANCELLED) }
        }
      })
      if (tts.speak(word, TextToSpeech.QUEUE_FLUSH, null, request.toString()) != TextToSpeech.SUCCESS) {
        finish(request, FAILED)
      }
    } catch (_: Exception) {
      finish(request, FAILED)
    }
  }

  private fun finish(request: Long, error: String? = null) {
    if (request != sequence) return
    val promise = pending ?: return
    pending = null
    timeout?.let { worker.value.removeCallbacks(it) }
    timeout = null
    releasePlayer()
    val tts = engine
    engine = null
    if (error != null) runCatching { tts?.stop() }
    runCatching { tts?.shutdown() }
    when (error) {
      null -> promise.resolve()
      CANCELLED -> promise.reject(CANCELLED, "Playback stopped.", null)
      else -> promise.reject("ERR_SPEECH", error, null)
    }
  }
}
