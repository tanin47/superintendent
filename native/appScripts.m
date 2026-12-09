#import <Foundation/Foundation.h>
#include <fcntl.h>
#include <stdint.h>
#include <sys/stat.h>
#include <unistd.h>

// Node-API is a stable C ABI that Electron exports, so the few functions used here are declared directly instead of
// downloading Node's headers. The symbols are resolved when Electron loads the addon (-undefined dynamic_lookup).
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;
typedef int napi_status;
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);
typedef void (*napi_finalize)(napi_env env, void *data, void *hint);
typedef void (*napi_threadsafe_function_call_js)(napi_env env, napi_value js_callback, void *context, void *data);

#define NAPI_AUTO_LENGTH SIZE_MAX
#define napi_tsfn_release 0
#define napi_tsfn_blocking 1

extern napi_status napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern napi_status napi_set_named_property(napi_env, napi_value, const char *, napi_value);
extern napi_status napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern napi_status napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
extern napi_status napi_get_array_length(napi_env, napi_value, uint32_t *);
extern napi_status napi_get_element(napi_env, napi_value, uint32_t, napi_value *);
extern napi_status napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern napi_status napi_create_object(napi_env, napi_value *);
extern napi_status napi_create_int32(napi_env, int32_t, napi_value *);
extern napi_status napi_get_null(napi_env, napi_value *);
extern napi_status napi_get_undefined(napi_env, napi_value *);
extern napi_status napi_throw_error(napi_env, const char *, const char *);
extern napi_status napi_call_function(napi_env, napi_value, napi_value, size_t, const napi_value *, napi_value *);
extern napi_status napi_create_threadsafe_function(napi_env, napi_value, napi_value, napi_value, size_t, size_t, void *, napi_finalize, void *,
                                                   napi_threadsafe_function_call_js, napi_threadsafe_function *);
extern napi_status napi_call_threadsafe_function(napi_threadsafe_function, void *, int);
extern napi_status napi_release_threadsafe_function(napi_threadsafe_function, int);

static NSString *stringArgument(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != 0) return nil;
  char *buffer = malloc(length + 1);
  napi_get_value_string_utf8(env, value, buffer, length + 1, &length);
  NSString *string = [[NSString alloc] initWithBytes:buffer length:length encoding:NSUTF8StringEncoding];
  free(buffer);
  return string;
}

static napi_value makeString(napi_env env, NSString *string) {
  napi_value value;
  napi_create_string_utf8(env, string.UTF8String, NAPI_AUTO_LENGTH, &value);
  return value;
}

static napi_value scriptsFolder(napi_env env, napi_callback_info info) {
  NSError *error = nil;
  NSURL *url = [NSFileManager.defaultManager URLForDirectory:NSApplicationScriptsDirectory inDomain:NSUserDomainMask appropriateForURL:nil create:NO error:&error];
  if (url == nil) {
    napi_throw_error(env, NULL, (error.localizedDescription ?: @"Failed to find the Application Scripts folder.").UTF8String);
    return NULL;
  }
  return makeString(env, url.path);
}

static void callExit(napi_env env, napi_value callback, void *context, void *data) {
  NSString *message = (__bridge_transfer NSString *)data;
  if (env == NULL) return;
  napi_value argument, undefined;
  if (message.length > 0) argument = makeString(env, message);
  else napi_get_null(env, &argument);
  napi_get_undefined(env, &undefined);
  napi_call_function(env, undefined, callback, 1, &argument, NULL);
}

typedef struct {
  int fd;
  dev_t device;
  ino_t inode;
} PipeEnd;

static PipeEnd pipeEnd(int fd) {
  struct stat info;
  fstat(fd, &info);
  return (PipeEnd){fd, info.st_dev, info.st_ino};
}

// NSUserUnixTask closes the script's ends of the output pipes itself, but not of the input pipe. By the time the script
// exits, a closed end's number may belong to another file the app opened, so an end is only closed if its number still
// refers to the same pipe.
static void closePipeEnd(PipeEnd end) {
  struct stat info;
  if (fstat(end.fd, &info) == 0 && info.st_dev == end.device && info.st_ino == end.inode) close(end.fd);
}

static BOOL openPipe(int fds[2]) {
  if (pipe(fds) != 0) return NO;
  fcntl(fds[0], F_SETFD, FD_CLOEXEC);
  fcntl(fds[1], F_SETFD, FD_CLOEXEC);
  return YES;
}

static napi_value run(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 3) {
    napi_throw_error(env, NULL, "run(script, args, onExit) needs 3 arguments.");
    return NULL;
  }

  NSString *script = stringArgument(env, argv[0]);
  uint32_t count = 0;
  if (script == nil || napi_get_array_length(env, argv[1], &count) != 0) {
    napi_throw_error(env, NULL, "run() needs a script path and an array of arguments.");
    return NULL;
  }
  NSMutableArray<NSString *> *arguments = [NSMutableArray arrayWithCapacity:count];
  for (uint32_t i = 0; i < count; i++) {
    napi_value element;
    napi_get_element(env, argv[1], i, &element);
    NSString *argument = stringArgument(env, element);
    if (argument == nil) {
      napi_throw_error(env, NULL, "run() arguments must be strings.");
      return NULL;
    }
    [arguments addObject:argument];
  }

  NSError *error = nil;
  NSUserUnixTask *task = [[NSUserUnixTask alloc] initWithURL:[NSURL fileURLWithPath:script] error:&error];
  if (task == nil) {
    napi_throw_error(env, NULL, (error.localizedDescription ?: @"Failed to open the script.").UTF8String);
    return NULL;
  }

  int input[2], output[2], errors[2];
  if (!openPipe(input) || !openPipe(output) || !openPipe(errors)) {
    napi_throw_error(env, NULL, "Failed to create the pipes for the script.");
    return NULL;
  }

  napi_value name;
  napi_threadsafe_function onExit;
  napi_create_string_utf8(env, "appScripts.run", NAPI_AUTO_LENGTH, &name);
  napi_create_threadsafe_function(env, argv[2], NULL, name, 0, 1, NULL, NULL, NULL, callExit, &onExit);

  NSFileHandle *childInput = [[NSFileHandle alloc] initWithFileDescriptor:input[0] closeOnDealloc:NO];
  NSFileHandle *childOutput = [[NSFileHandle alloc] initWithFileDescriptor:output[1] closeOnDealloc:NO];
  NSFileHandle *childErrors = [[NSFileHandle alloc] initWithFileDescriptor:errors[1] closeOnDealloc:NO];
  task.standardInput = childInput;
  task.standardOutput = childOutput;
  task.standardError = childErrors;

  PipeEnd childInputEnd = pipeEnd(input[0]), childOutputEnd = pipeEnd(output[1]), childErrorsEnd = pipeEnd(errors[1]);
  [task executeWithArguments:arguments completionHandler:^(NSError *taskError) {
    closePipeEnd(childInputEnd);
    closePipeEnd(childOutputEnd);
    closePipeEnd(childErrorsEnd);
    NSString *message = taskError == nil ? @"" : taskError.localizedDescription;
    napi_call_threadsafe_function(onExit, (__bridge_retained void *)message, napi_tsfn_blocking);
    napi_release_threadsafe_function(onExit, napi_tsfn_release);
  }];

  napi_value result, fd;
  napi_create_object(env, &result);
  napi_create_int32(env, input[1], &fd);
  napi_set_named_property(env, result, "stdin", fd);
  napi_create_int32(env, output[0], &fd);
  napi_set_named_property(env, result, "stdout", fd);
  napi_create_int32(env, errors[0], &fd);
  napi_set_named_property(env, result, "stderr", fd);
  return result;
}

static void exportFunction(napi_env env, napi_value exports, const char *name, napi_callback callback) {
  napi_value function;
  napi_create_function(env, name, NAPI_AUTO_LENGTH, callback, NULL, &function);
  napi_set_named_property(env, exports, name, function);
}

__attribute__((visibility("default"))) int32_t node_api_module_get_api_version_v1(void) {
  return 8;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  exportFunction(env, exports, "scriptsFolder", scriptsFolder);
  exportFunction(env, exports, "run", run);
  return exports;
}
