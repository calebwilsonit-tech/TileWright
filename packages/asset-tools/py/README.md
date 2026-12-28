These scripts run **inside Blender**, as a separate program the engine starts. They use Blender's `bpy` API, which is GPL, so they
are licensed GPL-3.0-or-later. The engine (MIT) never imports `bpy`: it starts Blender and exchanges files with it.
