# BouncyCastle: ML-KEM und X25519 werden ueber Klassen gefunden, die R8 sonst entfernt
-keep class org.bouncycastle.** { *; }
-dontwarn org.bouncycastle.**
# kotlinx.serialization
-keepattributes *Annotation*, InnerClasses
-keepclassmembers @kotlinx.serialization.Serializable class ** { *** Companion; *** serializer(...); }
