# MinEdge OS — XDP/eBPF Build Makefile (Linux 7.3 LTS)
# Membutuhkan: clang, llvm-strip, libbpf-dev, linux-headers-7.3 (x86_64)

CLANG ?= clang
LLVM_STRIP ?= llvm-strip
ARCH ?= x86
MULTIARCH_INC := $(shell test -d /usr/include/x86_64-linux-gnu && echo -I/usr/include/x86_64-linux-gnu)
CFLAGS := -O2 -g -Wall -Wextra -Werror -target bpf -mcpu=v3 -D__TARGET_ARCH_$(ARCH) -D__BPF__ $(MULTIARCH_INC)

OBJ := xdp_minedge_drop.bpf.o

.PHONY: all clean

all: $(OBJ)

$(OBJ): xdp_minedge_drop.c xdp_minedge_common.h
	$(CLANG) $(CFLAGS) -c xdp_minedge_drop.c -o $(OBJ)
	$(LLVM_STRIP) -g $(OBJ)
	@echo "[minedge-ebpf] Built $(OBJ). Untuk produksi Linux 7.3 LTS, tanda tangani BPF object sebelum attach."

clean:
	rm -f $(OBJ)
