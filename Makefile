# ==============================================================================
# NOVA OS — Master Build Makefile
# Target: x86_64 Freestanding Higher-Half Kernel
# ==============================================================================

CC      := gcc
LD      := ld
NASM    := nasm
RM      := rm -rf
MKDIR   := mkdir -p

PROJECT_DIR := $(shell pwd)
BUILD_DIR   := $(PROJECT_DIR)/build
KERNEL_DIR  := $(PROJECT_DIR)/kernel
INCLUDE_DIR := $(PROJECT_DIR)/include
SCRIPTS_DIR := $(PROJECT_DIR)/scripts
BOOT_DIR    := $(PROJECT_DIR)/boot

KERNEL_ELF  := $(BUILD_DIR)/nova-kernel.elf
ISO_IMAGE   := $(BUILD_DIR)/nova-os.iso
LINKER_LD   := $(KERNEL_DIR)/arch/x86_64/linker.ld

# Compiler & Assembler Flags
CFLAGS := \
    -std=gnu11 \
    -Wall \
    -Wextra \
    -Werror=implicit-function-declaration \
    -Wno-unused-parameter \
    -ffreestanding \
    -fno-builtin \
    -fno-stack-protector \
    -fno-pic \
    -fno-pie \
    -mno-80387 \
    -mno-mmx \
    -mno-3dnow \
    -mno-sse \
    -mno-sse2 \
    -mno-red-zone \
    -mcmodel=kernel \
    -m64 \
    -I$(INCLUDE_DIR) \
    -I$(KERNEL_DIR) \
    -I$(PROJECT_DIR) \
    -O2 -g

NASMFLAGS := -f elf64 -g -F dwarf

LDFLAGS := \
    -nostdlib \
    -static \
    -m elf_x86_64 \
    -z max-page-size=0x1000 \
    -T $(LINKER_LD)

# Discover Kernel Sources
C_SRCS   := $(shell find $(KERNEL_DIR) -type f -name '*.c' 2>/dev/null)
ASM_SRCS := $(shell find $(KERNEL_DIR) -type f -name '*.asm' 2>/dev/null)

C_OBJS   := $(patsubst $(KERNEL_DIR)/%.c, $(BUILD_DIR)/obj/%.o, $(C_SRCS))
ASM_OBJS := $(patsubst $(KERNEL_DIR)/%.asm, $(BUILD_DIR)/obj/%_asm.o, $(ASM_SRCS))
ALL_OBJS := $(ASM_OBJS) $(C_OBJS)

.PHONY: all kernel iso run run-serial run-kvm clean help

all: kernel

help:
	@echo "NOVA OS Build Targets:"
	@echo "  make kernel      - Compile the higher-half kernel ELF ($(KERNEL_ELF))"
	@echo "  make iso         - Create the bootable hybrid ISO image ($(ISO_IMAGE))"
	@echo "  make run         - Run NOVA OS in QEMU (graphical window + serial to stdio)"
	@echo "  make run-serial  - Run NOVA OS in QEMU headless (serial to stdio only)"
	@echo "  make run-kvm     - Run NOVA OS in QEMU with KVM hardware acceleration"
	@echo "  make clean       - Remove all build artifacts"

$(BUILD_DIR)/obj/%.o: $(KERNEL_DIR)/%.c
	@$(MKDIR) $(dir $@)
	@echo "[CC]  $<"
	@$(CC) $(CFLAGS) -c $< -o $@

$(BUILD_DIR)/obj/%_asm.o: $(KERNEL_DIR)/%.asm
	@$(MKDIR) $(dir $@)
	@echo "[ASM] $<"
	@$(NASM) $(NASMFLAGS) $< -o $@

kernel: $(KERNEL_ELF)

$(KERNEL_ELF): $(ALL_OBJS) $(LINKER_LD)
	@$(MKDIR) $(dir $@)
	@echo "[LD]  Linking $@"
	@$(LD) $(LDFLAGS) $(ALL_OBJS) -o $@
	@echo "[NOVA] Kernel binary created successfully: $@"

iso: $(ISO_IMAGE)

$(ISO_IMAGE): $(KERNEL_ELF) $(SCRIPTS_DIR)/create-iso.sh $(BOOT_DIR)/limine.conf
	@chmod +x $(SCRIPTS_DIR)/create-iso.sh
	@bash $(SCRIPTS_DIR)/create-iso.sh

run: iso
	@chmod +x $(SCRIPTS_DIR)/run-qemu.sh
	@bash $(SCRIPTS_DIR)/run-qemu.sh gui

run-serial: iso
	@chmod +x $(SCRIPTS_DIR)/run-qemu.sh
	@bash $(SCRIPTS_DIR)/run-qemu.sh serial

run-kvm: iso
	@chmod +x $(SCRIPTS_DIR)/run-qemu.sh
	@bash $(SCRIPTS_DIR)/run-qemu.sh kvm

clean:
	@echo "[CLEAN] Removing build directory..."
	@$(RM) $(BUILD_DIR)
	@echo "[CLEAN] Complete."
