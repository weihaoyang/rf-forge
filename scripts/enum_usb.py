import ctypes
from ctypes import c_int, c_ubyte, c_uint16, c_uint8, c_void_p, POINTER, Structure, byref, create_string_buffer

lib = ctypes.CDLL('libusb-1.0') if False else None

# find libusb dll
import glob, os
cands = []
for root in (r'F:\gps\tools'):
    for p in glob.glob(os.path.join(root, '**', 'libusb-1.0.dll'), recursive=True):
        cands.append(p)
print('dll candidates:', cands)

# use the pip libusb1 module's loaded lib instead
import libusb1 as L

class dev_desc(Structure):
    _fields_ = [
        ('bLength', c_ubyte), ('bDescriptorType', c_ubyte), ('bcdUSB', c_uint16),
        ('bDeviceClass', c_ubyte), ('bDeviceSubClass', c_ubyte), ('bDeviceProtocol', c_ubyte),
        ('bMaxPacketSize0', c_ubyte), ('idVendor', c_uint16), ('idProduct', c_uint16),
        ('bcdDevice', c_uint16), ('iManufacturer', c_ubyte), ('iProduct', c_ubyte),
        ('iSerialNumber', c_ubyte), ('bNumConfigurations', c_ubyte),
    ]

ctx = ctypes.c_void_p()
rc = L.libusb_init_context(byref(ctx), None, 0)
print('init rc =', rc)
if rc != 0:
    raise SystemExit(1)

devs = POINTER(ctypes.c_void_p)()
cnt = c_int()
rc = L.libusb_get_device_list(ctx, byref(devs))
print('enumerate rc =', rc, 'count =', cnt.value)
for i in range(cnt.value):
    d = devs[i]
    dd = dev_desc()
    L.libusb_get_device_descriptor(d, byref(dd))
    prod = ''
    if dd.iProduct:
        buf = create_string_buffer(255)
        if L.libusb_get_string_descriptor_ascii(d, dd.iProduct, buf, 255) > 0:
            prod = buf.value.decode('utf-8', 'replace')
    print('  vid=%04x pid=%04x prod=%s' % (dd.idVendor, dd.idProduct, prod))
L.libusb_free_device_list(devs, 1)
L.libusb_exit(ctx)
