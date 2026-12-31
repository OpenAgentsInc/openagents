/* Firm reason: 5 (Runtime dlopen("libvulkan.so") Vulkan 1.1+ compute host & VK_KHR_16bit_storage
   capability/scratch manager for Android FeZealotQ8, Issue #15055; zero static libvulkan link). */
#ifndef PSIONIC_PLATFORM_ZEALOT_VULKAN_H
#define PSIONIC_PLATFORM_ZEALOT_VULKAN_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct PmcZgVulkanEngine PmcZgVulkanEngine;

PmcZgVulkanEngine *pmc_zg_vulkan_open(char *err, size_t errcap);
void pmc_zg_vulkan_close(PmcZgVulkanEngine *eng);

const char *pmc_zg_vulkan_device_name(const PmcZgVulkanEngine *eng);
bool pmc_zg_vulkan_has_16bit_storage(const PmcZgVulkanEngine *eng);
bool pmc_zg_vulkan_has_8bit_storage(const PmcZgVulkanEngine *eng);
bool pmc_zg_vulkan_has_fp16_int8(const PmcZgVulkanEngine *eng);
size_t pmc_zg_vulkan_scratch_bytes(const PmcZgVulkanEngine *eng);

/* Allocates/ensures transient GPU staging scratch buffer when foregrounded. */
int pmc_zg_vulkan_ensure_scratch(PmcZgVulkanEngine *eng, size_t min_bytes);

/* Waits on compute queue idle and releases transient Vulkan scratch memory immediately
   during Android onStop / background drain (<= 150 ms cap). */
void pmc_zg_vulkan_drain_scratch(PmcZgVulkanEngine *eng);

#ifdef __cplusplus
}
#endif

#endif
