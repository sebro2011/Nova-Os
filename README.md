# NOVA OS

<div align="center">

![NOVA OS](https://img.shields.io/badge/NOVA_OS-64--bit_Kernel-6366f1?style=for-the-badge&logo=target&logoColor=white)
![Architecture](https://img.shields.io/badge/Architecture-x86__64-3b82f6?style=for-the-badge)
![Status](https://img.shields.io/badge/Status-Phase_0_Foundation-10b981?style=for-the-badge)
![License](https://img.shields.io/badge/License-Proprietary_Core-8b5cf6?style=for-the-badge)

**A completely new, independent, 64-bit operating system designed from scratch with a modular higher-half kernel and a premium Liquid Glass graphical desktop environment.**

</div>

---

## Project Overview

**NOVA OS** is an independent operating system engineered without using the Linux kernel or relying on any existing OS codebase. Written natively in C and x86_64 Assembly, NOVA OS prioritizes:

- **Clean Subsystem Architecture**: Decoupled, modular design across physical/virtual memory management, preemptive scheduling, virtual filesystem, and hardware abstraction.
- **Higher-Half Kernel Model**: Full 64-bit address space protection with kernel code placed at `0xFFFFFFFF80000000` and physical memory mapped via HHDM.
- **Native Liquid Glass Experience**: Software-rendered 32-bit ARGB desktop interface inspired by modern glassmorphic aesthetics, featuring translucent blurred panels, a dynamic dock, and smooth window composition.
- **Resource Efficiency**: Optimized to boot and deliver a responsive graphical desktop on low-resource x86_64 hardware (starting from 512 MB – 2 GB RAM).

---

## Repository Structure

```
nova-os/
├── boot/                   # Bootloader configuration and binaries (Limine)
│   ├── limine/             # Limine bootloader binaries and protocol headers
│   └── limine.conf         # Limine boot configuration
├── kernel/                 # Core operating system kernel (Ring 0)
│   ├── arch/               # Architecture-specific code (x86_64)
│   │   └── x86_64/         # GDT, IDT, Paging, Context Switching, Serial
│   ├── mm/                 # Memory Management (PMM, VMM, Heap)
│   ├── interrupts/         # Interrupt & Exception handling (PIC, APIC, IDT)
│   ├── scheduler/          # Threads, Processes, and Preemptive Scheduler
│   ├── drivers/            # Hardware drivers (Framebuffer, PS/2, PIT, ATA, PCI)
│   ├── sys/                # System services (Panic, Logging, System Calls)
│   └── kernel.c            # Kernel entry and initialization sequence
├── include/                # Public kernel and library header files
│   └── nova/               # Standard types, Limine protocol, OS version
├── filesystem/             # Virtual Filesystem, RamFS, and FAT32 drivers
├── gui/                    # 2D Rendering Engine & Window Compositor
├── applications/           # Native NOVA OS applications (Files, Terminal, Settings, etc.)
├── libraries/              # Native system libraries (libnova, libgui)
├── userland/               # User-mode bootstrap and runtime services
├── scripts/                # Build and VM helper scripts (ISO creation, QEMU launcher)
├── tests/                  # Automated integration tests and regression suites
├── docs/                   # Full technical documentation and architecture specs
├── build/                  # Build artifacts and binaries (ELF, ISO)
├── Makefile                # Root build automation
└── README.md               # Project overview
```

---

## Getting Started

### Prerequisites

NOVA OS builds under Linux (Ubuntu 22.04+, Linux Mint, or WSL2 on Windows). Ensure the required toolchain is installed:

```bash
sudo apt update && sudo apt install -y build-essential gcc nasm make xorriso mtools qemu-system-x86
```

### Compiling & Running

```bash
# Clone the repository
cd nova-os

# Compile kernel and generate the bootable ISO
make iso

# Launch in QEMU virtual machine
make run
```

---

## Documentation

- [Architecture Specification](docs/ARCHITECTURE.md): Complete technical blueprint, memory map, and subsystem design.
- [Development Roadmap](docs/ROADMAP.md): Detailed 10-phase milestone plan and acceptance criteria.
- [Dependencies Specification](docs/DEPENDENCIES.md): Toolchain requirements and compiler flags.
- [Build & Execution Guide](docs/BUILD.md): Step-by-step compilation, ISO generation, and debugging.
