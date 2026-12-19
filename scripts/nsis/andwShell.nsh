; Shortcut identity and pinned-list cleanup without the third-party WinShell plug-in.
;
; Uses only NSIS's own System plug-in and the COM declarations shipped with NSIS (Include\Win\COM.nsh and
; Propkey.nsh), calling documented Windows Shell interfaces. Written for ANDW from the interface documentation;
; no WinShell source or binary is used. scripts/nsis/no-winshell.mjs puts these macros into a copy of the
; electron-builder templates.
;
; The callers pass NSIS variables such as $newStartMenuLink. Do not pass $0-$6: the macros use them (saved and
; restored). As with a plug-in call, the NSIS error flag and the stack are left as they were.

!ifndef ANDW_SHELL_INCLUDED
!define ANDW_SHELL_INCLUDED

!include LogicLib.nsh
!include Win\COM.nsh
!include Win\Propkey.nsh

; Not declared by NSIS's COM.nsh (Windows SDK, shobjidl_core.h).
!ifndef CLSID_DestinationList
!define CLSID_DestinationList {77f10cf0-3db5-4966-b520-b7c54fd35ed6}
!endif
!ifndef IID_ICustomDestinationList
!define IID_ICustomDestinationList {6332debf-87b5-4670-90c0-5e57b408a49e}
${NSISCOMIFACEDECL}ICustomDestinationList DeleteList 10 (w)i
!endif
!ifndef CLSID_ApplicationDestinations
!define CLSID_ApplicationDestinations {86c14003-4d6b-4ef3-a7b4-0506663b2e68}
!endif
!ifndef IID_IApplicationDestinations
!define IID_IApplicationDestinations {12337d35-94c6-48a0-bce7-6a9c69d4d600}
${NSISCOMIFACEDECL}IApplicationDestinations SetAppID 3 (w)i
${NSISCOMIFACEDECL}IApplicationDestinations RemoveAllDestinations 5 ()i
!endif

!macro _AndwTrace STEP
  !ifmacrodef AndwTrace
    !insertmacro AndwTrace "${STEP}" $6
  !endif
!macroend

!macro _AndwSaveRegisters
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
!macroend

!macro _AndwRestoreRegisters
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; Sets System.AppUserModel.ID on an existing shortcut.
!macro AndwSetShortcutAppId LNK APPID
  !insertmacro _AndwSaveRegisters
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      StrCpy $5 "${LNK}"
      ${IPersistFile::Load} $1 '(r5,2).r6' ; STGM_READWRITE
      !insertmacro _AndwTrace "setAppId.load"
      ${If} $6 = 0
        ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r2)'
        ${If} $2 P<> 0
          System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r3'
          StrCpy $6 "${APPID}"
          System::Call '*(&w128 r6)p.r5'
          System::Call '*(&i2 31, &i6 0, p r5, p 0)p.r4' ; PROPVARIANT { VT_LPWSTR }
          ${IPropertyStore::SetValue} $2 '(r3,r4).r6'
          !insertmacro _AndwTrace "setAppId.setValue"
          ${IPropertyStore::Commit} $2 '().r6'
          !insertmacro _AndwTrace "setAppId.commit"
          System::Free $4
          System::Free $5
          System::Free $3
          ${IUnknown::Release} $2 ""
          StrCpy $5 "${LNK}"
          ${IPersistFile::Save} $1 '(r5,1).r6'
          !insertmacro _AndwTrace "setAppId.save"
        ${EndIf}
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
  !insertmacro _AndwRestoreRegisters
!macroend

; Removes a shortcut from the Start menu / taskbar pinned lists (IStartMenuPinnedList::RemoveFromList).
!macro AndwUnpinShortcut LNK
  !insertmacro _AndwSaveRegisters
  StrCpy $5 "${LNK}"
  StrCpy $1 0
  System::Call 'shell32::SHCreateItemFromParsingName(w r5, p 0, g "${IID_IShellItem}", *p .r1)i.r6'
  !insertmacro _AndwTrace "unpin.shellItem"
  ${If} $1 P<> 0
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_StartMenuPin} ${IID_IStartMenuPinnedList} r0 ""
    ${If} $0 P<> 0
      ${IStartMenuPinnedList::RemoveFromList} $0 '(r1).r6'
      !insertmacro _AndwTrace "unpin.removeFromList"
      ${IUnknown::Release} $0 ""
    ${EndIf}
    ${IUnknown::Release} $1 ""
  ${EndIf}
  !insertmacro _AndwRestoreRegisters
!macroend

; Removes the application's Jump List (custom and automatic destinations).
!macro AndwRemoveJumpList APPID
  !insertmacro _AndwSaveRegisters
  StrCpy $5 "${APPID}"
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_DestinationList} ${IID_ICustomDestinationList} r0 ""
  ${If} $0 P<> 0
    ${ICustomDestinationList::DeleteList} $0 '(r5).r6'
    !insertmacro _AndwTrace "jumpList.deleteList"
    ${IUnknown::Release} $0 ""
  ${EndIf}
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ApplicationDestinations} ${IID_IApplicationDestinations} r0 ""
  ${If} $0 P<> 0
    ${IApplicationDestinations::SetAppID} $0 '(r5).r6'
    !insertmacro _AndwTrace "jumpList.setAppId"
    ${If} $6 = 0
      ${IApplicationDestinations::RemoveAllDestinations} $0 '().r6'
      !insertmacro _AndwTrace "jumpList.removeAll"
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
  !insertmacro _AndwRestoreRegisters
!macroend

!endif ; ANDW_SHELL_INCLUDED
