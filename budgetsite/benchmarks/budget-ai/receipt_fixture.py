"""Small deterministic PNG receipts, drawn locally without third-party packages."""
import base64
import struct
import zlib

# Five rows of three pixels. Glyphs needed by the synthetic receipt only.
GLYPHS = {
    "A":"010101111101101", "B":"110101110101110", "C":"011100100100011",
    "D":"110101101101110", "E":"111100110100111", "J":"001001001101010",
    "L":"100100100100111", "O":"010101101101010", "P":"110101110100100",
    "R":"110101110101101", "S":"011100010001110", "T":"111010010010010",
    "U":"101101101101111", "I":"111010010010111", "N":"101111111111101",
    "0":"111101101101111", "1":"010110010010111", "2":"110001010100111",
    "3":"110001010001110", "4":"101101111001001", "5":"111100110001110",
    "6":"011100111101111", "7":"111001010010010", "8":"111101111101111",
    "9":"111101111001110", "/":"001001010100100", ",":"000000000010100",
    "$":"010111110011010",
}


def receipt_data_uri(ambiguous=False):
    width, height, scale = 440, 220, 5
    pixels = bytearray([255] * (width * height))

    def write(line, x, y):
        for char in line:
            glyph = GLYPHS.get(char, "0" * 15)
            for n, bit in enumerate(glyph):
                if bit == "1":
                    gx, gy = x + (n % 3) * scale, y + (n // 3) * scale
                    for dy in range(scale):
                        start = (gy + dy) * width + gx
                        pixels[start:start + scale] = bytes(scale)
            x += 4 * scale

    for line, y in [("RECIBO", 12), ("LOJA TESTE", 49),
                    ("PARC 24,50" if ambiguous else "TOTAL R$ 24,50", 90),
                    ("DATA 12/03/2027", 140)]:
        write(line, 12, y)

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)

    raw = b"".join(b"\0" + pixels[y * width:(y + 1) * width] for y in range(height))
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", width, height, 8, 0, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
    return "data:image/png;base64," + base64.b64encode(png).decode("ascii")
