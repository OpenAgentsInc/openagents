/* Firm reason: 5 (Runtime dlopen("libvulkan.so") Vulkan 1.1+ compute host & VK_KHR_16bit_storage
   capability/scratch manager for Android FeZealotQ8, Issue #15055; zero static libvulkan link). */
#include "zealot-vulkan.h"

#include <dlfcn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* Minimal self-contained Vulkan 1.1 C11 ABI definitions so neither NDK CMakeLists.txt nor
   host JVM test builds require external Vulkan headers or link-time -lvulkan. */
typedef uint32_t VkFlags;
typedef uint32_t VkBool32;
typedef uint64_t VkDeviceSize;
typedef int32_t  VkResult;
typedef int32_t  VkStructureType;

#define ZVK_SUCCESS 0
#define ZVK_STRUCTURE_TYPE_APPLICATION_INFO             0
#define ZVK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO         1
#define ZVK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO     2
#define ZVK_STRUCTURE_TYPE_DEVICE_CREATE_INFO           3
#define ZVK_STRUCTURE_TYPE_SUBMIT_INFO                  4
#define ZVK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO         5
#define ZVK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE          6
#define ZVK_STRUCTURE_TYPE_FENCE_CREATE_INFO            8
#define ZVK_STRUCTURE_TYPE_BUFFER_CREATE_INFO           12
#define ZVK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO    16
#define ZVK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_INFO   18
#define ZVK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO 29
#define ZVK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO  30
#define ZVK_STRUCTURE_TYPE_DESC_SET_LAYOUT_CREATE_INFO  32
#define ZVK_STRUCTURE_TYPE_DESC_POOL_CREATE_INFO        33
#define ZVK_STRUCTURE_TYPE_DESC_SET_ALLOCATE_INFO       34
#define ZVK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET         35
#define ZVK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO     39
#define ZVK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO 40
#define ZVK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO    42
#define ZVK_FENCE_CREATE_SIGNALED_BIT                   0x00000001U
#define ZVK_MAX_DRAIN_TIMEOUT_NS                        150000000ULL /* 150 ms */
#define ZVK_QUEUE_COMPUTE_BIT                           0x00000002U
#define ZVK_BUFFER_USAGE_STORAGE_BUFFER_BIT             0x00000020U
#define ZVK_SHARING_MODE_EXCLUSIVE                      0
#define ZVK_MEMORY_PROPERTY_HOST_VISIBLE_BIT            0x00000002U
#define ZVK_MEMORY_PROPERTY_HOST_COHERENT_BIT           0x00000004U
#define ZVK_DESCRIPTOR_TYPE_STORAGE_BUFFER              7
#define ZVK_SHADER_STAGE_COMPUTE_BIT                    0x00000020U
#define ZVK_PIPELINE_BIND_POINT_COMPUTE                 1
#define ZVK_COMMAND_POOL_CREATE_RESET_BIT               0x00000002U
#define ZVK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT    0x00000001U
#define ZVK_WHOLE_SIZE                                  (~0ULL)
#define ZVK_API_VERSION_1_1                             ((1U << 22) | (1U << 12))

typedef struct VkInstance_T *VkInstance;
typedef struct VkPhysicalDevice_T *VkPhysicalDevice;
typedef struct VkDevice_T *VkDevice;
typedef struct VkQueue_T *VkQueue;
typedef struct VkCommandBuffer_T *VkCommandBuffer;
typedef uint64_t VkBuffer;
typedef uint64_t VkDeviceMemory;
typedef uint64_t VkFence;
typedef uint64_t VkShaderModule;
typedef uint64_t VkDescriptorSetLayout;
typedef uint64_t VkPipelineLayout;
typedef uint64_t VkPipeline;
typedef uint64_t VkDescriptorPool;
typedef uint64_t VkDescriptorSet;
typedef uint64_t VkCommandPool;

/* Validated Vulkan 1.0/1.1 SPIR-V GLCompute kernel (`spirv-val --target-env vulkan1.0` & `vulkan1.1`,
   zero `OpCapability Int64`, LocalSize 64x1x1): Out[M,N] = A[M,K] * B[N,K]^T + Bias[N]. */
static const uint32_t k_zvk_matproj_spv[410] = {
    0x07230203U, 0x00010000U, 0x00070000U, 0x00000046U, 0x00000000U, 0x00020011U, 0x00000001U, 0x0006000bU,
    0x00000001U, 0x4c534c47U, 0x6474732eU, 0x3035342eU, 0x00000000U, 0x0003000eU, 0x00000000U, 0x00000001U,
    0x0006000fU, 0x00000005U, 0x00000002U, 0x6e69616dU, 0x00000000U, 0x00000003U, 0x00060010U, 0x00000002U,
    0x00000011U, 0x00000040U, 0x00000001U, 0x00000001U, 0x00040047U, 0x00000003U, 0x0000000bU, 0x0000001cU,
    0x00040047U, 0x00000004U, 0x00000006U, 0x00000004U, 0x00050048U, 0x00000005U, 0x00000000U, 0x00000023U,
    0x00000000U, 0x00030047U, 0x00000005U, 0x00000003U, 0x00040047U, 0x00000006U, 0x00000022U, 0x00000000U,
    0x00040047U, 0x00000006U, 0x00000021U, 0x00000000U, 0x00040047U, 0x00000007U, 0x00000022U, 0x00000000U,
    0x00040047U, 0x00000007U, 0x00000021U, 0x00000001U, 0x00040047U, 0x00000008U, 0x00000022U, 0x00000000U,
    0x00040047U, 0x00000008U, 0x00000021U, 0x00000002U, 0x00040047U, 0x00000009U, 0x00000022U, 0x00000000U,
    0x00040047U, 0x00000009U, 0x00000021U, 0x00000003U, 0x00050048U, 0x0000000aU, 0x00000000U, 0x00000023U,
    0x00000000U, 0x00050048U, 0x0000000aU, 0x00000001U, 0x00000023U, 0x00000004U, 0x00050048U, 0x0000000aU,
    0x00000002U, 0x00000023U, 0x00000008U, 0x00030047U, 0x0000000aU, 0x00000002U, 0x00020013U, 0x0000000bU,
    0x00030021U, 0x0000000cU, 0x0000000bU, 0x00040015U, 0x0000000dU, 0x00000020U, 0x00000000U, 0x00030016U,
    0x0000000eU, 0x00000020U, 0x00020014U, 0x0000000fU, 0x00040017U, 0x00000010U, 0x0000000dU, 0x00000003U,
    0x00040020U, 0x00000011U, 0x00000001U, 0x00000010U, 0x00040020U, 0x00000012U, 0x00000001U, 0x0000000dU,
    0x0003001dU, 0x00000004U, 0x0000000eU, 0x0003001eU, 0x00000005U, 0x00000004U, 0x00040020U, 0x00000013U,
    0x00000002U, 0x00000005U, 0x00040020U, 0x00000014U, 0x00000002U, 0x0000000eU, 0x0005001eU, 0x0000000aU,
    0x0000000dU, 0x0000000dU, 0x0000000dU, 0x00040020U, 0x00000015U, 0x00000009U, 0x0000000aU, 0x00040020U,
    0x00000016U, 0x00000009U, 0x0000000dU, 0x00040020U, 0x00000017U, 0x00000007U, 0x0000000dU, 0x00040020U,
    0x00000018U, 0x00000007U, 0x0000000eU, 0x0004002bU, 0x0000000dU, 0x00000019U, 0x00000000U, 0x0004002bU,
    0x0000000dU, 0x0000001aU, 0x00000001U, 0x0004002bU, 0x0000000dU, 0x0000001bU, 0x00000002U, 0x0004003bU,
    0x00000011U, 0x00000003U, 0x00000001U, 0x0004003bU, 0x00000013U, 0x00000006U, 0x00000002U, 0x0004003bU,
    0x00000013U, 0x00000007U, 0x00000002U, 0x0004003bU, 0x00000013U, 0x00000008U, 0x00000002U, 0x0004003bU,
    0x00000013U, 0x00000009U, 0x00000002U, 0x0004003bU, 0x00000015U, 0x0000001cU, 0x00000009U, 0x00050036U,
    0x0000000bU, 0x00000002U, 0x00000000U, 0x0000000cU, 0x000200f8U, 0x0000001dU, 0x0004003bU, 0x00000017U,
    0x0000001eU, 0x00000007U, 0x0004003bU, 0x00000018U, 0x0000001fU, 0x00000007U, 0x00050041U, 0x00000012U,
    0x00000020U, 0x00000003U, 0x00000019U, 0x0004003dU, 0x0000000dU, 0x00000021U, 0x00000020U, 0x00050041U,
    0x00000016U, 0x00000022U, 0x0000001cU, 0x00000019U, 0x0004003dU, 0x0000000dU, 0x00000023U, 0x00000022U,
    0x00050041U, 0x00000016U, 0x00000024U, 0x0000001cU, 0x0000001aU, 0x0004003dU, 0x0000000dU, 0x00000025U,
    0x00000024U, 0x00050041U, 0x00000016U, 0x00000026U, 0x0000001cU, 0x0000001bU, 0x0004003dU, 0x0000000dU,
    0x00000027U, 0x00000026U, 0x00050084U, 0x0000000dU, 0x00000028U, 0x00000023U, 0x00000025U, 0x000500b0U,
    0x0000000fU, 0x00000029U, 0x00000021U, 0x00000028U, 0x000300f7U, 0x0000002aU, 0x00000000U, 0x000400faU,
    0x00000029U, 0x0000002bU, 0x0000002aU, 0x000200f8U, 0x0000002bU, 0x00050086U, 0x0000000dU, 0x0000002cU,
    0x00000021U, 0x00000025U, 0x00050089U, 0x0000000dU, 0x0000002dU, 0x00000021U, 0x00000025U, 0x00050084U,
    0x0000000dU, 0x0000002eU, 0x0000002cU, 0x00000027U, 0x00050084U, 0x0000000dU, 0x0000002fU, 0x0000002dU,
    0x00000027U, 0x00060041U, 0x00000014U, 0x00000030U, 0x00000008U, 0x00000019U, 0x0000002dU, 0x0004003dU,
    0x0000000eU, 0x00000031U, 0x00000030U, 0x0003003eU, 0x0000001fU, 0x00000031U, 0x0003003eU, 0x0000001eU,
    0x00000019U, 0x000200f9U, 0x00000032U, 0x000200f8U, 0x00000032U, 0x000400f6U, 0x00000033U, 0x00000034U,
    0x00000000U, 0x000200f9U, 0x00000035U, 0x000200f8U, 0x00000035U, 0x0004003dU, 0x0000000dU, 0x00000036U,
    0x0000001eU, 0x000500b0U, 0x0000000fU, 0x00000037U, 0x00000036U, 0x00000027U, 0x000400faU, 0x00000037U,
    0x00000038U, 0x00000033U, 0x000200f8U, 0x00000038U, 0x00050080U, 0x0000000dU, 0x00000039U, 0x0000002eU,
    0x00000036U, 0x00050080U, 0x0000000dU, 0x0000003aU, 0x0000002fU, 0x00000036U, 0x00060041U, 0x00000014U,
    0x0000003bU, 0x00000006U, 0x00000019U, 0x00000039U, 0x00060041U, 0x00000014U, 0x0000003cU, 0x00000007U,
    0x00000019U, 0x0000003aU, 0x0004003dU, 0x0000000eU, 0x0000003dU, 0x0000003bU, 0x0004003dU, 0x0000000eU,
    0x0000003eU, 0x0000003cU, 0x00050085U, 0x0000000eU, 0x0000003fU, 0x0000003dU, 0x0000003eU, 0x0004003dU,
    0x0000000eU, 0x00000040U, 0x0000001fU, 0x00050081U, 0x0000000eU, 0x00000041U, 0x00000040U, 0x0000003fU,
    0x0003003eU, 0x0000001fU, 0x00000041U, 0x000200f9U, 0x00000034U, 0x000200f8U, 0x00000034U, 0x0004003dU,
    0x0000000dU, 0x00000042U, 0x0000001eU, 0x00050080U, 0x0000000dU, 0x00000043U, 0x00000042U, 0x0000001aU,
    0x0003003eU, 0x0000001eU, 0x00000043U, 0x000200f9U, 0x00000032U, 0x000200f8U, 0x00000033U, 0x0004003dU,
    0x0000000eU, 0x00000044U, 0x0000001fU, 0x00060041U, 0x00000014U, 0x00000045U, 0x00000009U, 0x00000019U,
    0x00000021U, 0x0003003eU, 0x00000045U, 0x00000044U, 0x000200f9U, 0x0000002aU, 0x000200f8U, 0x0000002aU,
    0x000100fdU, 0x00010038U
};

typedef void (*PFN_vkVoidFunction)(void);
typedef PFN_vkVoidFunction (*PFN_vkGetInstanceProcAddr)(VkInstance instance, const char *pName);

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    const char     *pApplicationName;
    uint32_t        applicationVersion;
    const char     *pEngineName;
    uint32_t        engineVersion;
    uint32_t        apiVersion;
} ZvkApplicationInfo;

typedef struct {
    VkStructureType           sType;
    const void               *pNext;
    VkFlags                   flags;
    const ZvkApplicationInfo *pApplicationInfo;
    uint32_t                  enabledLayerCount;
    const char *const        *ppEnabledLayerNames;
    uint32_t                  enabledExtensionCount;
    const char *const        *ppEnabledExtensionNames;
} ZvkInstanceCreateInfo;

typedef struct {
    uint32_t width;
    uint32_t height;
    uint32_t depth;
} ZvkExtent3D;

typedef struct {
    VkFlags     queueFlags;
    uint32_t    queueCount;
    uint32_t    timestampValidBits;
    ZvkExtent3D minImageTransferGranularity;
} ZvkQueueFamilyProperties;

typedef struct {
    char     extensionName[256];
    uint32_t specVersion;
} ZvkExtensionProperties;

typedef struct {
    uint32_t apiVersion;
    uint32_t driverVersion;
    uint32_t vendorID;
    uint32_t deviceID;
    uint32_t deviceType;
    char     deviceName[256];
    uint8_t  pipelineCacheUUID[16];
    uint8_t  limitsAndSparsePad[600];
} ZvkPhysicalDeviceProperties;

typedef struct {
    VkFlags  propertyFlags;
    uint32_t heapIndex;
} ZvkMemoryType;

typedef struct {
    VkDeviceSize size;
    VkFlags      flags;
} ZvkMemoryHeap;

typedef struct {
    uint32_t      memoryTypeCount;
    ZvkMemoryType memoryTypes[32];
    uint32_t      memoryHeapCount;
    ZvkMemoryHeap memoryHeaps[16];
} ZvkPhysicalDeviceMemoryProperties;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkFlags         flags;
    uint32_t        queueFamilyIndex;
    uint32_t        queueCount;
    const float    *pQueuePriorities;
} ZvkDeviceQueueCreateInfo;

typedef struct {
    VkStructureType                 sType;
    const void                     *pNext;
    VkFlags                         flags;
    uint32_t                        queueCreateInfoCount;
    const ZvkDeviceQueueCreateInfo *pQueueCreateInfos;
    uint32_t                        enabledLayerCount;
    const char *const              *ppEnabledLayerNames;
    uint32_t                        enabledExtensionCount;
    const char *const              *ppEnabledExtensionNames;
    const void                     *pEnabledFeatures;
} ZvkDeviceCreateInfo;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkFlags         flags;
    VkDeviceSize    size;
    VkFlags         usage;
    int32_t         sharingMode;
    uint32_t        queueFamilyIndexCount;
    const uint32_t *pQueueFamilyIndices;
} ZvkBufferCreateInfo;

typedef struct {
    VkDeviceSize size;
    VkDeviceSize alignment;
    uint32_t     memoryTypeBits;
} ZvkMemoryRequirements;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkDeviceSize    allocationSize;
    uint32_t        memoryTypeIndex;
} ZvkMemoryAllocateInfo;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkFlags         flags;
} ZvkFenceCreateInfo;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkFlags         flags;
    size_t          codeSize;
    const uint32_t *pCode;
} ZvkShaderModuleCreateInfo;

typedef struct {
    uint32_t    binding;
    int32_t     descriptorType;
    uint32_t    descriptorCount;
    VkFlags     stageFlags;
    const void *pImmutableSamplers;
} ZvkDescriptorSetLayoutBinding;

typedef struct {
    VkStructureType                      sType;
    const void                          *pNext;
    VkFlags                              flags;
    uint32_t                             bindingCount;
    const ZvkDescriptorSetLayoutBinding *pBindings;
} ZvkDescriptorSetLayoutCreateInfo;

typedef struct {
    VkFlags  stageFlags;
    uint32_t offset;
    uint32_t size;
} ZvkPushConstantRange;

typedef struct {
    VkStructureType              sType;
    const void                  *pNext;
    VkFlags                      flags;
    uint32_t                     setLayoutCount;
    const VkDescriptorSetLayout *pSetLayouts;
    uint32_t                     pushConstantRangeCount;
    const ZvkPushConstantRange  *pPushConstantRanges;
} ZvkPipelineLayoutCreateInfo;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkFlags         flags;
    VkFlags         stage;
    VkShaderModule  module;
    const char     *pName;
    const void     *pSpecializationInfo;
} ZvkPipelineShaderStageCreateInfo;

typedef struct {
    VkStructureType                  sType;
    const void                      *pNext;
    VkFlags                          flags;
    ZvkPipelineShaderStageCreateInfo stage;
    VkPipelineLayout                 layout;
    VkPipeline                       basePipelineHandle;
    int32_t                          basePipelineIndex;
} ZvkComputePipelineCreateInfo;

typedef struct {
    int32_t  type;
    uint32_t descriptorCount;
} ZvkDescriptorPoolSize;

typedef struct {
    VkStructureType              sType;
    const void                  *pNext;
    VkFlags                      flags;
    uint32_t                     maxSets;
    uint32_t                     poolSizeCount;
    const ZvkDescriptorPoolSize *pPoolSizes;
} ZvkDescriptorPoolCreateInfo;

typedef struct {
    VkStructureType              sType;
    const void                  *pNext;
    VkDescriptorPool             descriptorPool;
    uint32_t                     descriptorSetCount;
    const VkDescriptorSetLayout *pSetLayouts;
} ZvkDescriptorSetAllocateInfo;

typedef struct {
    VkBuffer     buffer;
    VkDeviceSize offset;
    VkDeviceSize range;
} ZvkDescriptorBufferInfo;

typedef struct {
    VkStructureType                sType;
    const void                    *pNext;
    VkDescriptorSet                dstSet;
    uint32_t                       dstBinding;
    uint32_t                       dstArrayElement;
    uint32_t                       descriptorCount;
    int32_t                        descriptorType;
    const void                    *pImageInfo;
    const ZvkDescriptorBufferInfo *pBufferInfo;
    const void                    *pTexelBufferView;
} ZvkWriteDescriptorSet;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkFlags         flags;
    uint32_t        queueFamilyIndex;
} ZvkCommandPoolCreateInfo;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkCommandPool   commandPool;
    int32_t         level;
    uint32_t        commandBufferCount;
} ZvkCommandBufferAllocateInfo;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkFlags         flags;
    const void     *pInheritanceInfo;
} ZvkCommandBufferBeginInfo;

typedef struct {
    VkStructureType        sType;
    const void            *pNext;
    uint32_t               waitSemaphoreCount;
    const uint64_t        *pWaitSemaphores;
    const VkFlags         *pWaitDstStageMask;
    uint32_t               commandBufferCount;
    const VkCommandBuffer *pCommandBuffers;
    uint32_t               signalSemaphoreCount;
    const uint64_t        *pSignalSemaphores;
} ZvkSubmitInfo;

typedef struct {
    VkStructureType sType;
    const void     *pNext;
    VkDeviceMemory  memory;
    VkDeviceSize    offset;
    VkDeviceSize    size;
} ZvkMappedMemoryRange;

typedef VkResult (*PFN_zvkCreateInstance)(const ZvkInstanceCreateInfo *, const void *, VkInstance *);
typedef void     (*PFN_zvkDestroyInstance)(VkInstance, const void *);
typedef VkResult (*PFN_zvkEnumeratePhysicalDevices)(VkInstance, uint32_t *, VkPhysicalDevice *);
typedef void     (*PFN_zvkGetPhysicalDeviceProperties)(VkPhysicalDevice, ZvkPhysicalDeviceProperties *);
typedef void     (*PFN_zvkGetPhysicalDeviceMemoryProperties)(VkPhysicalDevice, ZvkPhysicalDeviceMemoryProperties *);
typedef void     (*PFN_zvkGetPhysicalDeviceQueueFamilyProperties)(VkPhysicalDevice, uint32_t *, ZvkQueueFamilyProperties *);
typedef VkResult (*PFN_zvkEnumerateDeviceExtensionProperties)(VkPhysicalDevice, const char *, uint32_t *, ZvkExtensionProperties *);
typedef VkResult (*PFN_zvkCreateDevice)(VkPhysicalDevice, const ZvkDeviceCreateInfo *, const void *, VkDevice *);
typedef void     (*PFN_zvkDestroyDevice)(VkDevice, const void *);
typedef void     (*PFN_zvkGetDeviceQueue)(VkDevice, uint32_t, uint32_t, VkQueue *);
typedef VkResult (*PFN_zvkCreateFence)(VkDevice, const ZvkFenceCreateInfo *, const void *, VkFence *);
typedef void     (*PFN_zvkDestroyFence)(VkDevice, VkFence, const void *);
typedef VkResult (*PFN_zvkWaitForFences)(VkDevice, uint32_t, const VkFence *, VkBool32, uint64_t);
typedef VkResult (*PFN_zvkResetFences)(VkDevice, uint32_t, const VkFence *);
typedef VkResult (*PFN_zvkCreateBuffer)(VkDevice, const ZvkBufferCreateInfo *, const void *, VkBuffer *);
typedef void     (*PFN_zvkDestroyBuffer)(VkDevice, VkBuffer, const void *);
typedef void     (*PFN_zvkGetBufferMemoryRequirements)(VkDevice, VkBuffer, ZvkMemoryRequirements *);
typedef VkResult (*PFN_zvkAllocateMemory)(VkDevice, const ZvkMemoryAllocateInfo *, const void *, VkDeviceMemory *);
typedef void     (*PFN_zvkFreeMemory)(VkDevice, VkDeviceMemory, const void *);
typedef VkResult (*PFN_zvkBindBufferMemory)(VkDevice, VkBuffer, VkDeviceMemory, VkDeviceSize);
typedef VkResult (*PFN_zvkMapMemory)(VkDevice, VkDeviceMemory, VkDeviceSize, VkDeviceSize, VkFlags, void **);
typedef void     (*PFN_zvkUnmapMemory)(VkDevice, VkDeviceMemory);
typedef VkResult (*PFN_zvkFlushMappedMemoryRanges)(VkDevice, uint32_t, const ZvkMappedMemoryRange *);
typedef VkResult (*PFN_zvkInvalidateMappedMemoryRanges)(VkDevice, uint32_t, const ZvkMappedMemoryRange *);
typedef VkResult (*PFN_zvkCreateShaderModule)(VkDevice, const ZvkShaderModuleCreateInfo *, const void *, VkShaderModule *);
typedef void     (*PFN_zvkDestroyShaderModule)(VkDevice, VkShaderModule, const void *);
typedef VkResult (*PFN_zvkCreateDescriptorSetLayout)(VkDevice, const ZvkDescriptorSetLayoutCreateInfo *, const void *, VkDescriptorSetLayout *);
typedef void     (*PFN_zvkDestroyDescriptorSetLayout)(VkDevice, VkDescriptorSetLayout, const void *);
typedef VkResult (*PFN_zvkCreatePipelineLayout)(VkDevice, const ZvkPipelineLayoutCreateInfo *, const void *, VkPipelineLayout *);
typedef void     (*PFN_zvkDestroyPipelineLayout)(VkDevice, VkPipelineLayout, const void *);
typedef VkResult (*PFN_zvkCreateComputePipelines)(VkDevice, uint64_t, uint32_t, const ZvkComputePipelineCreateInfo *, const void *, VkPipeline *);
typedef void     (*PFN_zvkDestroyPipeline)(VkDevice, VkPipeline, const void *);
typedef VkResult (*PFN_zvkCreateDescriptorPool)(VkDevice, const ZvkDescriptorPoolCreateInfo *, const void *, VkDescriptorPool *);
typedef void     (*PFN_zvkDestroyDescriptorPool)(VkDevice, VkDescriptorPool, const void *);
typedef VkResult (*PFN_zvkAllocateDescriptorSets)(VkDevice, const ZvkDescriptorSetAllocateInfo *, VkDescriptorSet *);
typedef void     (*PFN_zvkUpdateDescriptorSets)(VkDevice, uint32_t, const ZvkWriteDescriptorSet *, uint32_t, const void *);
typedef VkResult (*PFN_zvkCreateCommandPool)(VkDevice, const ZvkCommandPoolCreateInfo *, const void *, VkCommandPool *);
typedef void     (*PFN_zvkDestroyCommandPool)(VkDevice, VkCommandPool, const void *);
typedef VkResult (*PFN_zvkAllocateCommandBuffers)(VkDevice, const ZvkCommandBufferAllocateInfo *, VkCommandBuffer *);
typedef VkResult (*PFN_zvkResetCommandBuffer)(VkCommandBuffer, VkFlags);
typedef VkResult (*PFN_zvkBeginCommandBuffer)(VkCommandBuffer, const ZvkCommandBufferBeginInfo *);
typedef VkResult (*PFN_zvkEndCommandBuffer)(VkCommandBuffer);
typedef void     (*PFN_zvkCmdBindPipeline)(VkCommandBuffer, int32_t, VkPipeline);
typedef void     (*PFN_zvkCmdBindDescriptorSets)(VkCommandBuffer, int32_t, VkPipelineLayout, uint32_t, uint32_t, const VkDescriptorSet *, uint32_t, const uint32_t *);
typedef void     (*PFN_zvkCmdPushConstants)(VkCommandBuffer, VkPipelineLayout, VkFlags, uint32_t, uint32_t, const void *);
typedef void     (*PFN_zvkCmdDispatch)(VkCommandBuffer, uint32_t, uint32_t, uint32_t);
typedef VkResult (*PFN_zvkQueueSubmit)(VkQueue, uint32_t, const ZvkSubmitInfo *, VkFence);

struct PmcZgVulkanEngine {
    void            *dl_handle;
    VkInstance       instance;
    VkPhysicalDevice phys_dev;
    VkDevice         device;
    VkQueue          compute_queue;
    uint32_t         compute_queue_family;
    bool             has_16bit_storage;
    bool             has_8bit_storage;
    bool             has_fp16_int8;
    bool             scratch_coherent;
    bool             pipeline_ready;
    char             device_name[256];

    VkBuffer              scratch_buf;
    VkDeviceMemory        scratch_mem;
    size_t                scratch_bytes;
    VkFence               drain_fence;
    VkShaderModule        shader_mod;
    VkDescriptorSetLayout desc_layout;
    VkPipelineLayout      pipeline_layout;
    VkPipeline            compute_pipeline;
    VkDescriptorPool      desc_pool;
    VkDescriptorSet       desc_set;
    VkCommandPool         cmd_pool;
    VkCommandBuffer       cmd_buf;

    ZvkPhysicalDeviceMemoryProperties mem_props;

    PFN_zvkDestroyInstance              fnDestroyInstance;
    PFN_zvkDestroyDevice                fnDestroyDevice;
    PFN_zvkCreateFence                  fnCreateFence;
    PFN_zvkDestroyFence                 fnDestroyFence;
    PFN_zvkWaitForFences                fnWaitForFences;
    PFN_zvkResetFences                  fnResetFences;
    PFN_zvkCreateBuffer                 fnCreateBuffer;
    PFN_zvkDestroyBuffer                fnDestroyBuffer;
    PFN_zvkGetBufferMemoryRequirements  fnGetBufferMemoryRequirements;
    PFN_zvkAllocateMemory               fnAllocateMemory;
    PFN_zvkFreeMemory                   fnFreeMemory;
    PFN_zvkBindBufferMemory             fnBindBufferMemory;
    PFN_zvkMapMemory                    fnMapMemory;
    PFN_zvkUnmapMemory                  fnUnmapMemory;
    PFN_zvkFlushMappedMemoryRanges      fnFlushMappedMemoryRanges;
    PFN_zvkInvalidateMappedMemoryRanges fnInvalidateMappedMemoryRanges;
    PFN_zvkCreateShaderModule           fnCreateShaderModule;
    PFN_zvkDestroyShaderModule          fnDestroyShaderModule;
    PFN_zvkCreateDescriptorSetLayout    fnCreateDescriptorSetLayout;
    PFN_zvkDestroyDescriptorSetLayout   fnDestroyDescriptorSetLayout;
    PFN_zvkCreatePipelineLayout         fnCreatePipelineLayout;
    PFN_zvkDestroyPipelineLayout        fnDestroyPipelineLayout;
    PFN_zvkCreateComputePipelines       fnCreateComputePipelines;
    PFN_zvkDestroyPipeline              fnDestroyPipeline;
    PFN_zvkCreateDescriptorPool         fnCreateDescriptorPool;
    PFN_zvkDestroyDescriptorPool        fnDestroyDescriptorPool;
    PFN_zvkAllocateDescriptorSets       fnAllocateDescriptorSets;
    PFN_zvkUpdateDescriptorSets         fnUpdateDescriptorSets;
    PFN_zvkCreateCommandPool            fnCreateCommandPool;
    PFN_zvkDestroyCommandPool           fnDestroyCommandPool;
    PFN_zvkAllocateCommandBuffers       fnAllocateCommandBuffers;
    PFN_zvkResetCommandBuffer           fnResetCommandBuffer;
    PFN_zvkBeginCommandBuffer           fnBeginCommandBuffer;
    PFN_zvkEndCommandBuffer             fnEndCommandBuffer;
    PFN_zvkCmdBindPipeline              fnCmdBindPipeline;
    PFN_zvkCmdBindDescriptorSets        fnCmdBindDescriptorSets;
    PFN_zvkCmdPushConstants             fnCmdPushConstants;
    PFN_zvkCmdDispatch                  fnCmdDispatch;
    PFN_zvkQueueSubmit                  fnQueueSubmit;
};

static void zvk_set_err(char *buf, size_t cap, const char *fmt, ...) {
    if (!buf || cap == 0) return;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, cap, fmt, ap);
    va_end(ap);
}

PmcZgVulkanEngine *pmc_zg_vulkan_open(char *err, size_t errcap) {
    void *lib = dlopen("libvulkan.so", RTLD_NOW | RTLD_LOCAL);
    if (!lib) {
        lib = dlopen("libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
    }
    if (!lib) {
        zvk_set_err(err, errcap, "libvulkan.so not available on this host");
        return NULL;
    }

    PFN_vkGetInstanceProcAddr gipa =
        (PFN_vkGetInstanceProcAddr)dlsym(lib, "vkGetInstanceProcAddr");
    if (!gipa) {
        dlclose(lib);
        zvk_set_err(err, errcap, "vkGetInstanceProcAddr missing in libvulkan.so");
        return NULL;
    }

    PFN_zvkCreateInstance fnCreateInstance =
        (PFN_zvkCreateInstance)gipa(NULL, "vkCreateInstance");
    if (!fnCreateInstance) {
        dlclose(lib);
        zvk_set_err(err, errcap, "vkCreateInstance missing");
        return NULL;
    }

    ZvkApplicationInfo appInfo;
    memset(&appInfo, 0, sizeof(appInfo));
    appInfo.sType = ZVK_STRUCTURE_TYPE_APPLICATION_INFO;
    appInfo.pApplicationName = "PsionicMobileZealot";
    appInfo.applicationVersion = 1;
    appInfo.pEngineName = "PsionicVulkanQ8";
    appInfo.engineVersion = 1;
    appInfo.apiVersion = ZVK_API_VERSION_1_1;

    ZvkInstanceCreateInfo ici;
    memset(&ici, 0, sizeof(ici));
    ici.sType = ZVK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
    ici.pApplicationInfo = &appInfo;

    VkInstance inst = NULL;
    if (fnCreateInstance(&ici, NULL, &inst) != ZVK_SUCCESS || !inst) {
        dlclose(lib);
        zvk_set_err(err, errcap, "vkCreateInstance failed");
        return NULL;
    }

    PFN_zvkDestroyInstance fnDestroyInstance =
        (PFN_zvkDestroyInstance)gipa(inst, "vkDestroyInstance");
    PFN_zvkEnumeratePhysicalDevices fnEnumPhys =
        (PFN_zvkEnumeratePhysicalDevices)gipa(inst, "vkEnumeratePhysicalDevices");
    PFN_zvkGetPhysicalDeviceProperties fnGetProps =
        (PFN_zvkGetPhysicalDeviceProperties)gipa(inst, "vkGetPhysicalDeviceProperties");
    PFN_zvkGetPhysicalDeviceMemoryProperties fnGetMemProps =
        (PFN_zvkGetPhysicalDeviceMemoryProperties)gipa(inst, "vkGetPhysicalDeviceMemoryProperties");
    PFN_zvkGetPhysicalDeviceQueueFamilyProperties fnGetQProps =
        (PFN_zvkGetPhysicalDeviceQueueFamilyProperties)gipa(inst, "vkGetPhysicalDeviceQueueFamilyProperties");
    PFN_zvkEnumerateDeviceExtensionProperties fnEnumExts =
        (PFN_zvkEnumerateDeviceExtensionProperties)gipa(inst, "vkEnumerateDeviceExtensionProperties");
    PFN_zvkCreateDevice fnCreateDevice =
        (PFN_zvkCreateDevice)gipa(inst, "vkCreateDevice");
    PFN_zvkDestroyDevice fnDestroyDevice =
        (PFN_zvkDestroyDevice)gipa(inst, "vkDestroyDevice");
    PFN_zvkGetDeviceQueue fnGetQueue =
        (PFN_zvkGetDeviceQueue)gipa(inst, "vkGetDeviceQueue");
    PFN_zvkCreateFence fnCreateFence =
        (PFN_zvkCreateFence)gipa(inst, "vkCreateFence");
    PFN_zvkDestroyFence fnDestroyFence =
        (PFN_zvkDestroyFence)gipa(inst, "vkDestroyFence");
    PFN_zvkWaitForFences fnWaitForFences =
        (PFN_zvkWaitForFences)gipa(inst, "vkWaitForFences");
    PFN_zvkCreateBuffer fnCreateBuffer =
        (PFN_zvkCreateBuffer)gipa(inst, "vkCreateBuffer");
    PFN_zvkDestroyBuffer fnDestroyBuffer =
        (PFN_zvkDestroyBuffer)gipa(inst, "vkDestroyBuffer");
    PFN_zvkGetBufferMemoryRequirements fnGetBufMemReq =
        (PFN_zvkGetBufferMemoryRequirements)gipa(inst, "vkGetBufferMemoryRequirements");
    PFN_zvkAllocateMemory fnAllocMem =
        (PFN_zvkAllocateMemory)gipa(inst, "vkAllocateMemory");
    PFN_zvkFreeMemory fnFreeMem =
        (PFN_zvkFreeMemory)gipa(inst, "vkFreeMemory");
    PFN_zvkBindBufferMemory fnBindBufMem =
        (PFN_zvkBindBufferMemory)gipa(inst, "vkBindBufferMemory");

    if (!fnDestroyInstance || !fnEnumPhys || !fnGetProps || !fnGetMemProps ||
        !fnGetQProps || !fnEnumExts || !fnCreateDevice || !fnDestroyDevice ||
        !fnGetQueue) {
        if (fnDestroyInstance) fnDestroyInstance(inst, NULL);
        dlclose(lib);
        zvk_set_err(err, errcap, "missing required Vulkan 1.1 device entrypoints");
        return NULL;
    }

    uint32_t devCount = 0;
    if (fnEnumPhys(inst, &devCount, NULL) != ZVK_SUCCESS || devCount == 0) {
        fnDestroyInstance(inst, NULL);
        dlclose(lib);
        zvk_set_err(err, errcap, "no Vulkan physical devices found");
        return NULL;
    }
    if (devCount > 8) devCount = 8;
    VkPhysicalDevice devs[8];
    if (fnEnumPhys(inst, &devCount, devs) != ZVK_SUCCESS || devCount == 0) {
        fnDestroyInstance(inst, NULL);
        dlclose(lib);
        zvk_set_err(err, errcap, "vkEnumeratePhysicalDevices failed");
        return NULL;
    }

    VkPhysicalDevice chosen = devs[0];
    ZvkPhysicalDeviceProperties props;
    memset(&props, 0, sizeof(props));
    fnGetProps(chosen, &props);

    uint32_t qCount = 0;
    fnGetQProps(chosen, &qCount, NULL);
    if (qCount > 16) qCount = 16;
    ZvkQueueFamilyProperties qProps[16];
    memset(qProps, 0, sizeof(qProps));
    if (qCount > 0) fnGetQProps(chosen, &qCount, qProps);

    int computeFam = -1;
    for (uint32_t i = 0; i < qCount; i++) {
        if ((qProps[i].queueFlags & ZVK_QUEUE_COMPUTE_BIT) != 0 && qProps[i].queueCount > 0) {
            computeFam = (int)i;
            break;
        }
    }
    if (computeFam < 0) {
        fnDestroyInstance(inst, NULL);
        dlclose(lib);
        zvk_set_err(err, errcap, "no Vulkan compute queue family");
        return NULL;
    }

    bool has16 = false, has8 = false, hasFp16Int8 = false;
    uint32_t extCount = 0;
    if (fnEnumExts(chosen, NULL, &extCount, NULL) == ZVK_SUCCESS && extCount > 0) {
        if (extCount > 512) extCount = 512;
        ZvkExtensionProperties *exts =
            (ZvkExtensionProperties *)calloc(extCount, sizeof(ZvkExtensionProperties));
        if (exts) {
            if (fnEnumExts(chosen, NULL, &extCount, exts) == ZVK_SUCCESS) {
                for (uint32_t i = 0; i < extCount; i++) {
                    if (strcmp(exts[i].extensionName, "VK_KHR_16bit_storage") == 0) has16 = true;
                    else if (strcmp(exts[i].extensionName, "VK_KHR_8bit_storage") == 0) has8 = true;
                    else if (strcmp(exts[i].extensionName, "VK_KHR_shader_float16_int8") == 0) hasFp16Int8 = true;
                }
            }
            free(exts);
        }
    }

    const char *enabledExts[3];
    uint32_t enabledExtCount = 0;
    if (has16) enabledExts[enabledExtCount++] = "VK_KHR_16bit_storage";
    if (has8) enabledExts[enabledExtCount++] = "VK_KHR_8bit_storage";
    if (hasFp16Int8) enabledExts[enabledExtCount++] = "VK_KHR_shader_float16_int8";

    float prio = 1.0f;
    ZvkDeviceQueueCreateInfo qci;
    memset(&qci, 0, sizeof(qci));
    qci.sType = ZVK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
    qci.queueFamilyIndex = (uint32_t)computeFam;
    qci.queueCount = 1;
    qci.pQueuePriorities = &prio;

    ZvkDeviceCreateInfo dci;
    memset(&dci, 0, sizeof(dci));
    dci.sType = ZVK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
    dci.queueCreateInfoCount = 1;
    dci.pQueueCreateInfos = &qci;
    dci.enabledExtensionCount = enabledExtCount;
    dci.ppEnabledExtensionNames = enabledExtCount > 0 ? enabledExts : NULL;

    VkDevice dev = NULL;
    if (fnCreateDevice(chosen, &dci, NULL, &dev) != ZVK_SUCCESS || !dev) {
        /* Retry without optional extension enablement — clear extension flags honestly! */
        has16 = false;
        has8 = false;
        hasFp16Int8 = false;
        dci.enabledExtensionCount = 0;
        dci.ppEnabledExtensionNames = NULL;
        if (fnCreateDevice(chosen, &dci, NULL, &dev) != ZVK_SUCCESS || !dev) {
            fnDestroyInstance(inst, NULL);
            dlclose(lib);
            zvk_set_err(err, errcap, "vkCreateDevice failed");
            return NULL;
        }
    }

    VkQueue queue = NULL;
    fnGetQueue(dev, (uint32_t)computeFam, 0, &queue);

    PmcZgVulkanEngine *eng = (PmcZgVulkanEngine *)calloc(1, sizeof(PmcZgVulkanEngine));
    if (!eng) {
        fnDestroyDevice(dev, NULL);
        fnDestroyInstance(inst, NULL);
        dlclose(lib);
        return NULL;
    }
    eng->dl_handle = lib;
    eng->instance = inst;
    eng->phys_dev = chosen;
    eng->device = dev;
    eng->compute_queue = queue;
    eng->compute_queue_family = (uint32_t)computeFam;
    eng->has_16bit_storage = has16;
    eng->has_8bit_storage = has8;
    eng->has_fp16_int8 = hasFp16Int8;
    fnGetMemProps(chosen, &eng->mem_props);

    snprintf(
        eng->device_name,
        sizeof(eng->device_name),
        "%s (Vulkan 1.1%s)",
        props.deviceName[0] ? props.deviceName : "Android Vulkan GPU",
        has16 ? " + 16bit_storage" : ""
    );

    eng->fnDestroyInstance = fnDestroyInstance;
    eng->fnDestroyDevice = fnDestroyDevice;
    eng->fnCreateFence = fnCreateFence;
    eng->fnDestroyFence = fnDestroyFence;
    eng->fnWaitForFences = fnWaitForFences;
    eng->fnResetFences = (PFN_zvkResetFences)gipa(inst, "vkResetFences");
    eng->fnCreateBuffer = fnCreateBuffer;
    eng->fnDestroyBuffer = fnDestroyBuffer;
    eng->fnGetBufferMemoryRequirements = fnGetBufMemReq;
    eng->fnAllocateMemory = fnAllocMem;
    eng->fnFreeMemory = fnFreeMem;
    eng->fnBindBufferMemory = fnBindBufMem;
    eng->fnMapMemory = (PFN_zvkMapMemory)gipa(inst, "vkMapMemory");
    eng->fnUnmapMemory = (PFN_zvkUnmapMemory)gipa(inst, "vkUnmapMemory");
    eng->fnFlushMappedMemoryRanges = (PFN_zvkFlushMappedMemoryRanges)gipa(inst, "vkFlushMappedMemoryRanges");
    eng->fnInvalidateMappedMemoryRanges = (PFN_zvkInvalidateMappedMemoryRanges)gipa(inst, "vkInvalidateMappedMemoryRanges");
    eng->fnCreateShaderModule = (PFN_zvkCreateShaderModule)gipa(inst, "vkCreateShaderModule");
    eng->fnDestroyShaderModule = (PFN_zvkDestroyShaderModule)gipa(inst, "vkDestroyShaderModule");
    eng->fnCreateDescriptorSetLayout = (PFN_zvkCreateDescriptorSetLayout)gipa(inst, "vkCreateDescriptorSetLayout");
    eng->fnDestroyDescriptorSetLayout = (PFN_zvkDestroyDescriptorSetLayout)gipa(inst, "vkDestroyDescriptorSetLayout");
    eng->fnCreatePipelineLayout = (PFN_zvkCreatePipelineLayout)gipa(inst, "vkCreatePipelineLayout");
    eng->fnDestroyPipelineLayout = (PFN_zvkDestroyPipelineLayout)gipa(inst, "vkDestroyPipelineLayout");
    eng->fnCreateComputePipelines = (PFN_zvkCreateComputePipelines)gipa(inst, "vkCreateComputePipelines");
    eng->fnDestroyPipeline = (PFN_zvkDestroyPipeline)gipa(inst, "vkDestroyPipeline");
    eng->fnCreateDescriptorPool = (PFN_zvkCreateDescriptorPool)gipa(inst, "vkCreateDescriptorPool");
    eng->fnDestroyDescriptorPool = (PFN_zvkDestroyDescriptorPool)gipa(inst, "vkDestroyDescriptorPool");
    eng->fnAllocateDescriptorSets = (PFN_zvkAllocateDescriptorSets)gipa(inst, "vkAllocateDescriptorSets");
    eng->fnUpdateDescriptorSets = (PFN_zvkUpdateDescriptorSets)gipa(inst, "vkUpdateDescriptorSets");
    eng->fnCreateCommandPool = (PFN_zvkCreateCommandPool)gipa(inst, "vkCreateCommandPool");
    eng->fnDestroyCommandPool = (PFN_zvkDestroyCommandPool)gipa(inst, "vkDestroyCommandPool");
    eng->fnAllocateCommandBuffers = (PFN_zvkAllocateCommandBuffers)gipa(inst, "vkAllocateCommandBuffers");
    eng->fnResetCommandBuffer = (PFN_zvkResetCommandBuffer)gipa(inst, "vkResetCommandBuffer");
    eng->fnBeginCommandBuffer = (PFN_zvkBeginCommandBuffer)gipa(inst, "vkBeginCommandBuffer");
    eng->fnEndCommandBuffer = (PFN_zvkEndCommandBuffer)gipa(inst, "vkEndCommandBuffer");
    eng->fnCmdBindPipeline = (PFN_zvkCmdBindPipeline)gipa(inst, "vkCmdBindPipeline");
    eng->fnCmdBindDescriptorSets = (PFN_zvkCmdBindDescriptorSets)gipa(inst, "vkCmdBindDescriptorSets");
    eng->fnCmdPushConstants = (PFN_zvkCmdPushConstants)gipa(inst, "vkCmdPushConstants");
    eng->fnCmdDispatch = (PFN_zvkCmdDispatch)gipa(inst, "vkCmdDispatch");
    eng->fnQueueSubmit = (PFN_zvkQueueSubmit)gipa(inst, "vkQueueSubmit");

    if (fnCreateFence) {
        ZvkFenceCreateInfo fci;
        memset(&fci, 0, sizeof(fci));
        fci.sType = ZVK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
        fci.flags = ZVK_FENCE_CREATE_SIGNALED_BIT;
        VkFence fence = 0;
        if (fnCreateFence(dev, &fci, NULL, &fence) == ZVK_SUCCESS) {
            eng->drain_fence = fence;
        }
    }

    if (eng->fnCreateShaderModule && eng->fnCreateDescriptorSetLayout &&
        eng->fnCreatePipelineLayout && eng->fnCreateComputePipelines &&
        eng->fnCreateDescriptorPool && eng->fnAllocateDescriptorSets &&
        eng->fnUpdateDescriptorSets && eng->fnCreateCommandPool &&
        eng->fnAllocateCommandBuffers && eng->fnBeginCommandBuffer &&
        eng->fnEndCommandBuffer && eng->fnCmdBindPipeline &&
        eng->fnCmdBindDescriptorSets && eng->fnCmdPushConstants &&
        eng->fnCmdDispatch && eng->fnQueueSubmit && eng->fnMapMemory &&
        eng->fnUnmapMemory && eng->fnResetFences && eng->fnWaitForFences) {
        ZvkShaderModuleCreateInfo smci;
        memset(&smci, 0, sizeof(smci));
        smci.sType = ZVK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
        smci.codeSize = sizeof(k_zvk_matproj_spv);
        smci.pCode = k_zvk_matproj_spv;

        ZvkDescriptorSetLayoutBinding bindings[4];
        memset(bindings, 0, sizeof(bindings));
        for (uint32_t b = 0; b < 4U; b++) {
            bindings[b].binding = b;
            bindings[b].descriptorType = ZVK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
            bindings[b].descriptorCount = 1U;
            bindings[b].stageFlags = ZVK_SHADER_STAGE_COMPUTE_BIT;
        }
        ZvkDescriptorSetLayoutCreateInfo dslci;
        memset(&dslci, 0, sizeof(dslci));
        dslci.sType = ZVK_STRUCTURE_TYPE_DESC_SET_LAYOUT_CREATE_INFO;
        dslci.bindingCount = 4U;
        dslci.pBindings = bindings;

        ZvkPushConstantRange pcr;
        pcr.stageFlags = ZVK_SHADER_STAGE_COMPUTE_BIT;
        pcr.offset = 0U;
        pcr.size = 12U;

        if (eng->fnCreateShaderModule(dev, &smci, NULL, &eng->shader_mod) == ZVK_SUCCESS &&
            eng->fnCreateDescriptorSetLayout(dev, &dslci, NULL, &eng->desc_layout) == ZVK_SUCCESS) {
            ZvkPipelineLayoutCreateInfo plci;
            memset(&plci, 0, sizeof(plci));
            plci.sType = ZVK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
            plci.setLayoutCount = 1U;
            plci.pSetLayouts = &eng->desc_layout;
            plci.pushConstantRangeCount = 1U;
            plci.pPushConstantRanges = &pcr;

            if (eng->fnCreatePipelineLayout(dev, &plci, NULL, &eng->pipeline_layout) == ZVK_SUCCESS) {
                ZvkComputePipelineCreateInfo cpci;
                memset(&cpci, 0, sizeof(cpci));
                cpci.sType = ZVK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO;
                cpci.stage.sType = ZVK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_INFO;
                cpci.stage.stage = ZVK_SHADER_STAGE_COMPUTE_BIT;
                cpci.stage.module = eng->shader_mod;
                cpci.stage.pName = "main";
                cpci.layout = eng->pipeline_layout;
                cpci.basePipelineIndex = -1;

                ZvkDescriptorPoolSize poolSz = { ZVK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 4U };
                ZvkDescriptorPoolCreateInfo dpci;
                memset(&dpci, 0, sizeof(dpci));
                dpci.sType = ZVK_STRUCTURE_TYPE_DESC_POOL_CREATE_INFO;
                dpci.maxSets = 1U;
                dpci.poolSizeCount = 1U;
                dpci.pPoolSizes = &poolSz;

                ZvkCommandPoolCreateInfo cmpci;
                memset(&cmpci, 0, sizeof(cmpci));
                cmpci.sType = ZVK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO;
                cmpci.flags = ZVK_COMMAND_POOL_CREATE_RESET_BIT;
                cmpci.queueFamilyIndex = (uint32_t)computeFam;

                if (eng->fnCreateComputePipelines(dev, 0ULL, 1U, &cpci, NULL, &eng->compute_pipeline) == ZVK_SUCCESS &&
                    eng->fnCreateDescriptorPool(dev, &dpci, NULL, &eng->desc_pool) == ZVK_SUCCESS &&
                    eng->fnCreateCommandPool(dev, &cmpci, NULL, &eng->cmd_pool) == ZVK_SUCCESS) {
                    ZvkDescriptorSetAllocateInfo dsai;
                    memset(&dsai, 0, sizeof(dsai));
                    dsai.sType = ZVK_STRUCTURE_TYPE_DESC_SET_ALLOCATE_INFO;
                    dsai.descriptorPool = eng->desc_pool;
                    dsai.descriptorSetCount = 1U;
                    dsai.pSetLayouts = &eng->desc_layout;

                    ZvkCommandBufferAllocateInfo cbai;
                    memset(&cbai, 0, sizeof(cbai));
                    cbai.sType = ZVK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
                    cbai.commandPool = eng->cmd_pool;
                    cbai.level = 0;
                    cbai.commandBufferCount = 1U;

                    if (eng->fnAllocateDescriptorSets(dev, &dsai, &eng->desc_set) == ZVK_SUCCESS &&
                        eng->fnAllocateCommandBuffers(dev, &cbai, &eng->cmd_buf) == ZVK_SUCCESS &&
                        eng->cmd_buf != NULL && eng->compute_queue != NULL && eng->drain_fence != 0) {
                        eng->pipeline_ready = true;
                    }
                }
            }
        }
    }

    /* Pre-stage a lightweight 4 MiB transient staging scratch buffer if buffer APIs exist */
    (void)pmc_zg_vulkan_ensure_scratch(eng, 4U * 1024U * 1024U);
    return eng;
}

int pmc_zg_vulkan_ensure_scratch(PmcZgVulkanEngine *eng, size_t min_bytes) {
    if (!eng || !eng->device) return -1;
    if (eng->scratch_bytes >= min_bytes && eng->scratch_buf != 0) return 0;
    if (!eng->fnCreateBuffer || !eng->fnDestroyBuffer || !eng->fnGetBufferMemoryRequirements ||
        !eng->fnAllocateMemory || !eng->fnFreeMemory || !eng->fnBindBufferMemory) {
        return -1;
    }
    pmc_zg_vulkan_drain_scratch(eng);

    ZvkBufferCreateInfo bci;
    memset(&bci, 0, sizeof(bci));
    bci.sType = ZVK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bci.size = (VkDeviceSize)min_bytes;
    bci.usage = ZVK_BUFFER_USAGE_STORAGE_BUFFER_BIT;
    bci.sharingMode = ZVK_SHARING_MODE_EXCLUSIVE;

    VkBuffer buf = 0;
    if (eng->fnCreateBuffer(eng->device, &bci, NULL, &buf) != ZVK_SUCCESS || buf == 0) {
        return -1;
    }
    ZvkMemoryRequirements req;
    memset(&req, 0, sizeof(req));
    eng->fnGetBufferMemoryRequirements(eng->device, buf, &req);

    int memIdx = -1;
    bool coherent = false;
    for (uint32_t i = 0; i < eng->mem_props.memoryTypeCount && i < 32; i++) {
        VkFlags pf = eng->mem_props.memoryTypes[i].propertyFlags;
        if ((req.memoryTypeBits & (1U << i)) != 0 &&
            (pf & (ZVK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | ZVK_MEMORY_PROPERTY_HOST_COHERENT_BIT)) ==
                (ZVK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | ZVK_MEMORY_PROPERTY_HOST_COHERENT_BIT)) {
            memIdx = (int)i;
            coherent = true;
            break;
        }
    }
    if (memIdx < 0) {
        for (uint32_t i = 0; i < eng->mem_props.memoryTypeCount && i < 32; i++) {
            if ((req.memoryTypeBits & (1U << i)) != 0 &&
                (eng->mem_props.memoryTypes[i].propertyFlags & ZVK_MEMORY_PROPERTY_HOST_VISIBLE_BIT) != 0) {
                memIdx = (int)i;
                break;
            }
        }
    }
    if (memIdx < 0) {
        for (uint32_t i = 0; i < eng->mem_props.memoryTypeCount && i < 32; i++) {
            if ((req.memoryTypeBits & (1U << i)) != 0) {
                memIdx = (int)i;
                break;
            }
        }
    }
    if (memIdx < 0) {
        eng->fnDestroyBuffer(eng->device, buf, NULL);
        return -1;
    }

    ZvkMemoryAllocateInfo mai;
    memset(&mai, 0, sizeof(mai));
    mai.sType = ZVK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    mai.allocationSize = req.size > 0 ? req.size : (VkDeviceSize)min_bytes;
    mai.memoryTypeIndex = (uint32_t)memIdx;

    VkDeviceMemory mem = 0;
    if (eng->fnAllocateMemory(eng->device, &mai, NULL, &mem) != ZVK_SUCCESS || mem == 0) {
        eng->fnDestroyBuffer(eng->device, buf, NULL);
        return -1;
    }
    if (eng->fnBindBufferMemory(eng->device, buf, mem, 0) != ZVK_SUCCESS) {
        eng->fnFreeMemory(eng->device, mem, NULL);
        eng->fnDestroyBuffer(eng->device, buf, NULL);
        return -1;
    }
    eng->scratch_buf = buf;
    eng->scratch_mem = mem;
    eng->scratch_bytes = (size_t)mai.allocationSize;
    eng->scratch_coherent = coherent;
    return 0;
}

void pmc_zg_vulkan_drain_scratch(PmcZgVulkanEngine *eng) {
    if (!eng) return;
    /* Bounded <= 150 ms fence wait (never unbounded vkQueueWaitIdle) */
    if (eng->device && eng->drain_fence != 0 && eng->fnWaitForFences) {
        (void)eng->fnWaitForFences(
            eng->device,
            1U,
            &eng->drain_fence,
            1U,
            ZVK_MAX_DRAIN_TIMEOUT_NS
        );
    }
    if (eng->device) {
        if (eng->scratch_buf != 0 && eng->fnDestroyBuffer) {
            eng->fnDestroyBuffer(eng->device, eng->scratch_buf, NULL);
            eng->scratch_buf = 0;
        }
        if (eng->scratch_mem != 0 && eng->fnFreeMemory) {
            eng->fnFreeMemory(eng->device, eng->scratch_mem, NULL);
            eng->scratch_mem = 0;
        }
    }
    eng->scratch_bytes = 0;
}

const char *pmc_zg_vulkan_device_name(const PmcZgVulkanEngine *eng) {
    return (eng && eng->device_name[0]) ? eng->device_name : "Vulkan unavailable";
}

bool pmc_zg_vulkan_has_16bit_storage(const PmcZgVulkanEngine *eng) {
    return eng ? eng->has_16bit_storage : false;
}

bool pmc_zg_vulkan_has_8bit_storage(const PmcZgVulkanEngine *eng) {
    return eng ? eng->has_8bit_storage : false;
}

bool pmc_zg_vulkan_has_fp16_int8(const PmcZgVulkanEngine *eng) {
    return eng ? eng->has_fp16_int8 : false;
}

size_t pmc_zg_vulkan_scratch_bytes(const PmcZgVulkanEngine *eng) {
    return eng ? eng->scratch_bytes : 0;
}

bool zealot_vk_is_ready(const PmcZgVulkanEngine *eng) {
    return eng != NULL && eng->device != NULL && eng->pipeline_ready;
}

static size_t zvk_align256(size_t n) {
    return (n + 255U) & ~255U;
}

int pmc_zg_vulkan_dispatch_matproj(
    PmcZgVulkanEngine *eng,
    const float *a_mk,
    const float *b_nk,
    const float *bias_n,
    uint32_t M,
    uint32_t N,
    uint32_t K,
    float *out_mn,
    double *out_gpu_ms
) {
    if (!zealot_vk_is_ready(eng) || !a_mk || !b_nk || !bias_n || !out_mn) return -1;
    if (M == 0 || N == 0 || K == 0 || M > 8192U || N > 4096U || K > 8192U) return -1;

    size_t bytes_a = (size_t)M * (size_t)K * sizeof(float);
    size_t bytes_b = (size_t)N * (size_t)K * sizeof(float);
    size_t bytes_bias = (size_t)N * sizeof(float);
    size_t bytes_out = (size_t)M * (size_t)N * sizeof(float);

    size_t off_a = 0U;
    size_t off_b = off_a + zvk_align256(bytes_a);
    size_t off_bias = off_b + zvk_align256(bytes_b);
    size_t off_out = off_bias + zvk_align256(bytes_bias);
    size_t total_need = off_out + zvk_align256(bytes_out);

    if (pmc_zg_vulkan_ensure_scratch(eng, total_need) != 0) return -2;

    void *mapped = NULL;
    if (eng->fnMapMemory(eng->device, eng->scratch_mem, 0ULL, (VkDeviceSize)total_need, 0U, &mapped) != ZVK_SUCCESS || !mapped) {
        return -3;
    }
    uint8_t *base = (uint8_t *)mapped;
    memcpy(base + off_a, a_mk, bytes_a);
    memcpy(base + off_b, b_nk, bytes_b);
    memcpy(base + off_bias, bias_n, bytes_bias);
    if (!eng->scratch_coherent && eng->fnFlushMappedMemoryRanges) {
        ZvkMappedMemoryRange mmr = { ZVK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE, NULL, eng->scratch_mem, 0ULL, ZVK_WHOLE_SIZE };
        (void)eng->fnFlushMappedMemoryRanges(eng->device, 1U, &mmr);
    }
    eng->fnUnmapMemory(eng->device, eng->scratch_mem);

    ZvkDescriptorBufferInfo dbi[4] = {
        { eng->scratch_buf, (VkDeviceSize)off_a, (VkDeviceSize)bytes_a },
        { eng->scratch_buf, (VkDeviceSize)off_b, (VkDeviceSize)bytes_b },
        { eng->scratch_buf, (VkDeviceSize)off_bias, (VkDeviceSize)bytes_bias },
        { eng->scratch_buf, (VkDeviceSize)off_out, (VkDeviceSize)bytes_out }
    };
    ZvkWriteDescriptorSet wds[4];
    memset(wds, 0, sizeof(wds));
    for (uint32_t i = 0; i < 4U; i++) {
        wds[i].sType = ZVK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
        wds[i].dstSet = eng->desc_set;
        wds[i].dstBinding = i;
        wds[i].descriptorCount = 1U;
        wds[i].descriptorType = ZVK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        wds[i].pBufferInfo = &dbi[i];
    }
    eng->fnUpdateDescriptorSets(eng->device, 4U, wds, 0U, NULL);

    if (eng->fnResetCommandBuffer) {
        (void)eng->fnResetCommandBuffer(eng->cmd_buf, 0U);
    }
    ZvkCommandBufferBeginInfo cbbi = { ZVK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, NULL, ZVK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT, NULL };
    if (eng->fnBeginCommandBuffer(eng->cmd_buf, &cbbi) != ZVK_SUCCESS) return -4;

    uint32_t push_mnk[3] = { M, N, K };
    uint32_t total_invocations = M * N;
    uint32_t groups_x = (total_invocations + 63U) / 64U;

    eng->fnCmdBindPipeline(eng->cmd_buf, ZVK_PIPELINE_BIND_POINT_COMPUTE, eng->compute_pipeline);
    eng->fnCmdBindDescriptorSets(eng->cmd_buf, ZVK_PIPELINE_BIND_POINT_COMPUTE, eng->pipeline_layout, 0U, 1U, &eng->desc_set, 0U, NULL);
    eng->fnCmdPushConstants(eng->cmd_buf, eng->pipeline_layout, ZVK_SHADER_STAGE_COMPUTE_BIT, 0U, sizeof(push_mnk), push_mnk);
    eng->fnCmdDispatch(eng->cmd_buf, groups_x, 1U, 1U);
    if (eng->fnEndCommandBuffer(eng->cmd_buf) != ZVK_SUCCESS) return -5;

    (void)eng->fnResetFences(eng->device, 1U, &eng->drain_fence);

    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);

    ZvkSubmitInfo si;
    memset(&si, 0, sizeof(si));
    si.sType = ZVK_STRUCTURE_TYPE_SUBMIT_INFO;
    si.commandBufferCount = 1U;
    si.pCommandBuffers = &eng->cmd_buf;
    if (eng->fnQueueSubmit(eng->compute_queue, 1U, &si, eng->drain_fence) != ZVK_SUCCESS) {
        return -6;
    }
    if (eng->fnWaitForFences(eng->device, 1U, &eng->drain_fence, 1U, ZVK_MAX_DRAIN_TIMEOUT_NS) != ZVK_SUCCESS) {
        return -7;
    }

    clock_gettime(CLOCK_MONOTONIC, &t1);
    if (out_gpu_ms) {
        *out_gpu_ms = (double)(t1.tv_sec - t0.tv_sec) * 1000.0 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-6;
    }

    mapped = NULL;
    if (eng->fnMapMemory(eng->device, eng->scratch_mem, (VkDeviceSize)off_out, (VkDeviceSize)bytes_out, 0U, &mapped) != ZVK_SUCCESS || !mapped) {
        return -8;
    }
    if (!eng->scratch_coherent && eng->fnInvalidateMappedMemoryRanges) {
        ZvkMappedMemoryRange mmr = { ZVK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE, NULL, eng->scratch_mem, 0ULL, ZVK_WHOLE_SIZE };
        (void)eng->fnInvalidateMappedMemoryRanges(eng->device, 1U, &mmr);
    }
    memcpy(out_mn, mapped, bytes_out);
    eng->fnUnmapMemory(eng->device, eng->scratch_mem);
    return 0;
}

void pmc_zg_vulkan_close(PmcZgVulkanEngine *eng) {
    if (!eng) return;
    pmc_zg_vulkan_drain_scratch(eng);
    if (eng->device) {
        if (eng->compute_pipeline != 0 && eng->fnDestroyPipeline) {
            eng->fnDestroyPipeline(eng->device, eng->compute_pipeline, NULL);
            eng->compute_pipeline = 0;
        }
        if (eng->pipeline_layout != 0 && eng->fnDestroyPipelineLayout) {
            eng->fnDestroyPipelineLayout(eng->device, eng->pipeline_layout, NULL);
            eng->pipeline_layout = 0;
        }
        if (eng->desc_pool != 0 && eng->fnDestroyDescriptorPool) {
            eng->fnDestroyDescriptorPool(eng->device, eng->desc_pool, NULL);
            eng->desc_pool = 0;
        }
        if (eng->desc_layout != 0 && eng->fnDestroyDescriptorSetLayout) {
            eng->fnDestroyDescriptorSetLayout(eng->device, eng->desc_layout, NULL);
            eng->desc_layout = 0;
        }
        if (eng->shader_mod != 0 && eng->fnDestroyShaderModule) {
            eng->fnDestroyShaderModule(eng->device, eng->shader_mod, NULL);
            eng->shader_mod = 0;
        }
        if (eng->cmd_pool != 0 && eng->fnDestroyCommandPool) {
            eng->fnDestroyCommandPool(eng->device, eng->cmd_pool, NULL);
            eng->cmd_pool = 0;
        }
    }
    if (eng->device && eng->drain_fence != 0 && eng->fnDestroyFence) {
        eng->fnDestroyFence(eng->device, eng->drain_fence, NULL);
        eng->drain_fence = 0;
    }
    if (eng->device && eng->fnDestroyDevice) {
        eng->fnDestroyDevice(eng->device, NULL);
        eng->device = NULL;
    }
    if (eng->instance && eng->fnDestroyInstance) {
        eng->fnDestroyInstance(eng->instance, NULL);
        eng->instance = NULL;
    }
    if (eng->dl_handle) {
        dlclose(eng->dl_handle);
        eng->dl_handle = NULL;
    }
    free(eng);
}
