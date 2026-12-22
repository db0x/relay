package de.db0x.relay.chat.net

import org.junit.Assert.assertEquals
import org.junit.Test

/** Was im Adressfeld landet, wenn Leute (und Tastaturen) ein Schema davor tippen. */
class SchemeTest {
    private fun split(s: String) = RelayApi.splitScheme(s)

    @Test fun ohneSchema() = assertEquals(null to "black.example.de/relay", split("black.example.de/relay"))
    @Test fun normal() = assertEquals("https" to "black.example.de", split("https://black.example.de"))
    @Test fun grossGeschrieben() = assertEquals("https" to "black.example.de", split("Https://black.example.de"))
    @Test fun ohneDoppelpunkt() = assertEquals("https" to "black.example.de", split("https//black.example.de"))
    @Test fun nurEinStrich() = assertEquals("http" to "10.0.2.2:5998", split("HTTP:/10.0.2.2:5998"))
    @Test fun nurSchema() = assertEquals("https" to "", split("https://"))
    @Test fun leerzeichen() = assertEquals("https" to "black.example.de", split("  https:// black.example.de "))
    @Test fun zeichenweise() {
        // So kommt es aus der Tastatur: jedes Zeichen ein onValueChange
        var scheme: String? = null; var field = ""
        for (c in "Https://black.example.de") {
            val (s, rest) = split(field + c); if (s != null) scheme = s; field = rest
        }
        assertEquals("https" to "black.example.de", scheme to field)
    }
    @Test fun hostMitHttp() = assertEquals(null to "httpbin.org", split("httpbin.org"))
}
