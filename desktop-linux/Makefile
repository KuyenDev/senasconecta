PREFIX ?= /app
APP_ID = io.github.kuyendev.senasosorno
BIN = senas-osorno

CFLAGS ?= -O2 -Wall -Wextra
PKGS = gtk4 webkitgtk-6.0

all: $(BIN)

$(BIN): src/main.c
	$(CC) $(CFLAGS) -o $(BIN) src/main.c $$(pkg-config --cflags --libs $(PKGS))

install: $(BIN)
	install -Dm755 $(BIN) $(DESTDIR)$(PREFIX)/bin/$(BIN)
	install -Dm644 $(APP_ID).desktop $(DESTDIR)$(PREFIX)/share/applications/$(APP_ID).desktop
	install -Dm644 $(APP_ID).metainfo.xml $(DESTDIR)$(PREFIX)/share/metainfo/$(APP_ID).metainfo.xml
	install -Dm644 icons/icon-128.png $(DESTDIR)$(PREFIX)/share/icons/hicolor/128x128/apps/$(APP_ID).png
	install -Dm644 icons/icon-256.png $(DESTDIR)$(PREFIX)/share/icons/hicolor/256x256/apps/$(APP_ID).png
	install -Dm644 icons/icon-512.png $(DESTDIR)$(PREFIX)/share/icons/hicolor/512x512/apps/$(APP_ID).png

clean:
	rm -f $(BIN)

.PHONY: all install clean
