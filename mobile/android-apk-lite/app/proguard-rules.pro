# ProGuard / R8 rules for MusicFlow APK Lite
# Keep WebView JavaScript interface methods
-keepclassmembers class com.musicflow.player.MainActivity$WebAppInterface {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Kotlin metadata
-keep class kotlin.Metadata { *; }

# Gson reads field names/generics by reflection; R8 renames them without these.
-keepattributes Signature, *Annotation*, InnerClasses, EnclosingMethod
-keep class com.google.gson.** { *; }
-keep class com.musicflow.player.** { *; }

# NanoHTTPD (fi.iki.elonen) / OkHttp / Okio
-keep class fi.iki.elonen.** { *; }
-dontwarn fi.iki.elonen.**
-dontwarn okhttp3.**
-dontwarn okio.**

# Keep AndroidX / legacy v4 media classes
-keep class androidx.media.** { *; }
-keep class android.support.v4.media.** { *; }
