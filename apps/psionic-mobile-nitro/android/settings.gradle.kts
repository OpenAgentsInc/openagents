pluginManagement {
  val nitro = java.util.Properties()
  val paths = file("../.nitro/android/paths.properties")
  paths.reader(Charsets.UTF_8).use { nitro.load(it) }
  val cliDirectory = nitro.getProperty("cliDirectory")
  includeBuild(File(cliDirectory, "android/gradle-plugin"))
  repositories {
    google()
    mavenCentral()
    gradlePluginPortal()
  }
}

dependencyResolutionManagement {
  repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
  repositories {
    google()
    mavenCentral()
  }
}

rootProject.name = "PsionicCode"

val nitro = java.util.Properties()
val paths = file("../.nitro/android/paths.properties")
paths.reader(Charsets.UTF_8).use { nitro.load(it) }
include(":app", ":runtime")
project(":runtime").projectDir = file(nitro.getProperty("runtimeDirectory"))
val configDirectory = nitro.getProperty("configDirectory")
gradle.beforeProject {
  extensions.extraProperties.set("nitroUIConfigDirectory", configDirectory)
}
