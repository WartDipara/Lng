package expo.modules.offlinespeech

import java.util.Locale

/** Android assets are immutable for the lifetime of this process. */
internal class RecordingIndex(files: Array<String>) {
  private val names = files.filterTo(hashSetOf()) { it.endsWith(".mp3") }
  private val qualified = names.mapNotNullTo(hashSetOf()) {
    val stem = it.removeSuffix(".mp3")
    if ('.' in stem) stem.substringBefore('.') else null
  }
  private val safeName = Regex("[a-z '-]+")

  fun find(word: String, partOfSpeech: String): String? {
    val key = word.trim().lowercase(Locale.ROOT)
    val pos = partOfSpeech.trim().lowercase(Locale.ROOT)
    if (!safeName.matches(key)) return null
    if (safeName.matches(pos) && "$key.$pos.mp3" in names) return "$key.$pos.mp3"
    // A recording for e.g. record.noun is not evidence that record.mp3
    // is suitable for the verb. Leave that pronunciation to offline TTS.
    return if (key !in qualified && "$key.mp3" in names) "$key.mp3" else null
  }
}
