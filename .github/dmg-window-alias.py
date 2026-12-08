# TEST-ONLY (relspeed/test-mac, do not merge).
#
# Reads the alias of the background picture out of a recorded .DS_Store and asks
# CoreFoundation to resolve it, with the image it belongs to mounted.
#   python3 -I .github/dmg-window-alias.py <.DS_Store>
import ctypes
import ctypes.util
import plistlib
import struct
import sys

data = open(sys.argv[1], 'rb').read()
at = data.find(b'icvpblob')
if at < 0:
    sys.exit('no icon view record in this file')
size = struct.unpack('>I', data[at + 8:at + 12])[0]
alias = plistlib.loads(data[at + 12:at + 12 + size]).get('backgroundImageAlias')
if not alias:
    sys.exit('the icon view names no background picture')

cf = ctypes.CDLL(ctypes.util.find_library('CoreFoundation'))
cf.CFDataCreate.restype = ctypes.c_void_p
cf.CFDataCreate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long]
cf.CFURLCreateBookmarkDataFromAliasRecord.restype = ctypes.c_void_p
cf.CFURLCreateBookmarkDataFromAliasRecord.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
cf.CFURLCreateByResolvingBookmarkData.restype = ctypes.c_void_p
cf.CFURLCreateByResolvingBookmarkData.argtypes = [
    ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p, ctypes.c_void_p,
    ctypes.POINTER(ctypes.c_ubyte), ctypes.POINTER(ctypes.c_void_p)]
cf.CFURLGetFileSystemRepresentation.restype = ctypes.c_ubyte
cf.CFURLGetFileSystemRepresentation.argtypes = [ctypes.c_void_p, ctypes.c_ubyte, ctypes.c_char_p, ctypes.c_long]

record = cf.CFDataCreate(None, alias, len(alias))
bookmark = cf.CFURLCreateBookmarkDataFromAliasRecord(None, record)
if not bookmark:
    sys.exit('no bookmark could be made from the alias')
stale = ctypes.c_ubyte(0)
error = ctypes.c_void_p(0)
# Without UI (1 << 8) and without mounting anything (1 << 9).
url = cf.CFURLCreateByResolvingBookmarkData(None, bookmark, (1 << 8) | (1 << 9), None, None,
                                            ctypes.byref(stale), ctypes.byref(error))
if not url:
    sys.exit('the background picture alias did NOT resolve')
path = ctypes.create_string_buffer(2048)
cf.CFURLGetFileSystemRepresentation(url, 1, path, 2048)
print('the background picture alias resolves to', path.value.decode(), '(stale)' if stale.value else '(fresh)')
