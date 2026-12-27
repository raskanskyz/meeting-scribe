import com.android.build.api.artifact.SingleArtifact
import javax.xml.parsers.DocumentBuilderFactory

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.meetingscribe.phone"
    compileSdk = 36
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "app.meetingscribe.phone"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlin {
        compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources.excludes += setOf("META-INF/{AL2.0,LGPL2.1}", "META-INF/versions/**", "META-INF/DEPENDENCIES")
    }
    testOptions { unitTests.isReturnDefaultValues = true }
}

/**
 * Fails the build when the merged manifest's ACCESS_LOCAL_NETWORK declaration does not match its targetSdk.
 * Android 17 grants local-network access implicitly to apps targeting 36 or lower, but withholds that grant
 * from one that declares the permission, so every connection to the Mac on the home Wi-Fi times out.
 * From targetSdk 37 the permission must be declared and asked for (PairScreen asks), so the line goes back then.
 * Reads the merged manifest so a library that adds the permission is caught too.
 */
abstract class CheckLocalNetworkPermission : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val mergedManifest: RegularFileProperty

    @get:OutputFile
    abstract val result: RegularFileProperty

    @TaskAction
    fun check() {
        val android = "http://schemas.android.com/apk/res/android"
        val factory = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
        val doc = factory.newDocumentBuilder().parse(mergedManifest.get().asFile)
        val usesSdk = doc.getElementsByTagName("uses-sdk").item(0) as? org.w3c.dom.Element
            ?: throw GradleException("The merged manifest has no uses-sdk element to read targetSdkVersion from.")
        val targetSdk = usesSdk.getAttributeNS(android, "targetSdkVersion").toInt()
        val declared = listOf("uses-permission", "uses-permission-sdk-23").any { tag ->
            val nodes = doc.getElementsByTagName(tag)
            (0 until nodes.length).any { i ->
                (nodes.item(i) as org.w3c.dom.Element).getAttributeNS(android, "name") == "android.permission.ACCESS_LOCAL_NETWORK"
            }
        }
        if (targetSdk < 37 && declared) throw GradleException(
            "targetSdk $targetSdk declares android.permission.ACCESS_LOCAL_NETWORK. Android 17 then withholds the implicit " +
                "local-network grant and the phone cannot reach the Mac on Wi-Fi. Remove the uses-permission line, or move targetSdk to 37.",
        )
        if (targetSdk >= 37 && !declared) throw GradleException(
            "targetSdk $targetSdk does not declare android.permission.ACCESS_LOCAL_NETWORK. Android 17 blocks the local network " +
                "for this target unless the permission is declared and granted; add the uses-permission line back.",
        )
        result.get().asFile.writeText("targetSdk=$targetSdk declared=$declared\n")
    }
}

androidComponents {
    onVariants { variant ->
        val name = variant.name.replaceFirstChar { it.uppercase() }
        val checkTask = tasks.register<CheckLocalNetworkPermission>("check${name}LocalNetworkPermission") {
            group = "verification"
            description = "Checks the ${variant.name} manifest declares ACCESS_LOCAL_NETWORK exactly when targetSdk is 37 or higher."
            mergedManifest.set(variant.artifacts.get(SingleArtifact.MERGED_MANIFEST))
            result.set(layout.buildDirectory.file("intermediates/local-network-check/${variant.name}.txt"))
        }
        // On assemble too, so install-android.sh can never put such a build on a phone.
        tasks.matching { it.name == "assemble$name" || it.name == "check" }.configureEach { dependsOn(checkTask) }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.09.00")
    implementation(composeBom)
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.work:work-runtime-ktx:2.10.5")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // Pinned: the phone only ever encrypts, and a test decrypts its output.
    implementation("com.github.android-password-store:kage:0.3.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    testImplementation("org.json:json:20250517")

    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test:rules:1.7.0")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
    androidTestImplementation("androidx.work:work-testing:2.10.5")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
