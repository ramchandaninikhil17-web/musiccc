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

# NanoHTTPD / OkHttp / Okio
-keep class org.nanohttpd.** { *; }
-dontwarn org.nanohttpd.**
-dontwarn okhttp3.**
-dontwarn okio.**

# Keep AndroidX media classes
-keep class androidx.media.** { *; }
