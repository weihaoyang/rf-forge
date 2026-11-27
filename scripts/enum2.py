import ctypes, sys
from ctypes import byref, c_int, c_void_p, POINTER, Structure, c_ubyte, c_uint16, create_string_buffer

DLLS = [
    r'F:\pluto\gps-sdr-sim\player\libusb-1.0.dll',
    r'F:\gps\tools\libusb\VS2025\MS64\dll\libusb-1.0.dll',
    r'F:\gps\tools\libusb\VS2022\MS64\dll\libusb-1.0.dll',
]

class dev_desc(Structure):
    _fields_ = [
        ('bLength', c_ubyte), ('bDescriptorType', c_ubyte), ('bcdUSB', c_uint16),
        ('bDeviceClass', c_ubyte), ('bDeviceSubClass', c_ubyte), ('bDeviceProtocol', c_ubyte),
        ('bMaxPacketSize0', c_ubyte), ('idVendor', c_uint16), ('idProduct', c_uint16),
        ('bcdDevice', c_uint16), ('iManufacturer', c_ubyte), ('iProduct', c_ubyte),
        ('iSerialNumber', c_ubyte), ('bNumConfigurations', c_ubyte),
    ]

for dll in DLLS:
    try:
        L = ctypes.CDLL(dll)
        L.libusb_init.argtypes = [POINTER(c_void_p)]
        L.libusb_init.restype = c_int
        L.libusb_get_device_list.argtypes = [c_void_p, POINTER(POINTER(c_void_p))]
        L.libusb_get_device_list.restype = c_int
        L.libusb_get_device_descriptor.argtypes = [c_void_p, POINTER(dev_desc)]
        L.libusb_get_device_descriptor.restype = c_int
        L.libusb_get_string_descriptor_ascii.argtypes = [c_void_p, c_int, c_void_p, c_int]
        L.libusb_get_string_descriptor_ascii.restype = c_int
        L.libusb_free_device_list.argtypes = [POINTER(c_void_p), c_int]
        L.libusb_exit.argtypes = [c_void_p]
        ctx = c_void_p()
        rc = L.libusb_init(byref(ctx))
        print('== %s  init=%d' % (dll, rc))
        devs = POINTER(c_void_p)()
        rc = L.libusb_get_device_list(ctx, byref(devs))
        n = 0
        if rc == 0:
            while devs[n]:
                n += 1
            for i in range(n):
                d = devs[i]
                dd = dev_desc()
                L.libusb_get_device_descriptor(d, byref(dd))
                prod = ''
                if dd.iProduct:
                    buf = create_string_buffer(255)
                    if L.libusb_get_string_descriptor_ascii(d, dd.iProduct, buf, 255) > 0:
                        prod = buf.value.decode('utf-8', 'replace')
                print('   vid=%04x pid=%04x prod=%s' % (dd.idVendor, dd.idProduct, prod))
            L.libusb_free_device_list(devs, 1)
        else:
            print('   enumerate rc =', rc)
        L.libusb_exit(ctx)
        if rc == 0:
            break
    except Exception as e:
        print('== %s  ERROR %r' % (dll, e))
