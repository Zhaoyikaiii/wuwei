@echo off
rem Zig 0.16 cannot compile simdutf with the VS 18 C++ headers.
rem Use Ghostty's scalar code path for the native MSVC build.
"%WUWEI_NATIVE_ZIG%" %* -Dsimd=false
exit /b %errorlevel%
