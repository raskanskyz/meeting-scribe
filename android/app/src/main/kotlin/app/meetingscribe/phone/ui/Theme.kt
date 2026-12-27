package app.meetingscribe.phone.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.sp

/** The Mac app's Paper tokens (styles.css), light and dark. */
class Paper(
    val bg: Color, val panel: Color, val panel2: Color, val line: Color,
    val text: Color, val dim: Color, val faint: Color, val accent: Color, val onAccent: Color, val ok: Color,
)

private val Light = Paper(
    Color(0xFFF6F1E8), Color(0xFFEEE7DA), Color(0xFFFBF8F2), Color(0xFFDCD2C0),
    Color(0xFF1F1B16), Color(0xFF5F564A), Color(0xFF766B5C), Color(0xFFA4322A), Color(0xFFFFFFFF), Color(0xFF3F7A4A),
)
private val Dark = Paper(
    Color(0xFF1C1915), Color(0xFF171411), Color(0xFF221F1A), Color(0xFF34302A),
    Color(0xFFECE4D6), Color(0xFFB1A694), Color(0xFF948A79), Color(0xFFE0705F), Color(0xFF1C1915), Color(0xFF8FC79A),
)

val LocalPaper = staticCompositionLocalOf { Light }

@Composable
fun PaperTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val p = if (dark) Dark else Light
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        background = p.bg, surface = p.bg, onBackground = p.text, onSurface = p.text,
        primary = p.accent, onPrimary = p.onAccent, surfaceVariant = p.panel2, outline = p.line,
        onSurfaceVariant = p.dim, secondaryContainer = p.panel, onSecondaryContainer = p.text,
    )
    val type = Typography(
        headlineMedium = TextStyle(fontFamily = FontFamily.Serif, fontSize = 28.sp, color = p.text),
        titleMedium = TextStyle(fontFamily = FontFamily.Serif, fontSize = 18.sp, color = p.text),
        bodyLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontSize = 16.sp, color = p.text),
        bodyMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontSize = 14.sp, color = p.text),
        labelMedium = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = p.faint),
    )
    androidx.compose.runtime.CompositionLocalProvider(LocalPaper provides p) {
        MaterialTheme(colorScheme = scheme, typography = type, content = content)
    }
}
