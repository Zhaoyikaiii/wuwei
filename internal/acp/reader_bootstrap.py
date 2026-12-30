"""Keep embedded readers out of the Windows command line. JSON follows the source."""
import sys

# Only the launcher supplies this byte count, computed from its embedded script.
# Read the binary stream before any text decoding or newline conversion.
size = int(sys.argv.pop())
source = sys.stdin.buffer.read(size)
if len(source) != size:
    raise EOFError("incomplete embedded reader")
exec(compile(source, "<wuwei-reader>", "exec"))
